import express from 'express';
import pg from 'pg';
import { createClient } from 'redis';

const PORT = Number(process.env.PORT || 3000);
const CACHE_KEY = 'players:all';
const CACHE_SECONDS = 30;

// "db" and "cache" are the service names in compose.yaml.
// Docker's built-in DNS turns them into the right container addresses.
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const cache = createClient({ url: process.env.REDIS_URL });
cache.on('error', (e) => console.error('Redis error:', e.message));

const app = express();
app.use(express.json());

// Health check: used by Docker (see the healthcheck in compose.yaml).
app.get('/health', async (_req, res) => {
  try {
    await db.query('SELECT 1');
    await cache.ping();
    res.json({ status: 'ok', database: 'up', cache: 'up', container: process.env.HOSTNAME });
  } catch (e) {
    res.status(503).json({ status: 'error', error: e.message });
  }
});

// List players: Redis first, Postgres if the cache is empty.
app.get('/api/players', async (_req, res) => {
  const cached = await cache.get(CACHE_KEY);
  if (cached) return res.json({ source: 'cache', players: JSON.parse(cached) });

  const { rows } = await db.query('SELECT * FROM players ORDER BY rating DESC, name');
  await cache.set(CACHE_KEY, JSON.stringify(rows), { EX: CACHE_SECONDS });
  res.json({ source: 'database', players: rows });
});

app.get('/api/players/:id', async (req, res) => {
  const { rows } = await db.query('SELECT * FROM players WHERE id = $1', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Player not found' });
  res.json(rows[0]);
});

// Add a scouting report, then clear the cache so the list is fresh.
app.post('/api/players', async (req, res) => {
  const { name, position, club, age, rating, notes } = req.body || {};
  if (!name || !position) return res.status(400).json({ error: 'name and position are required' });
  const r = Number(rating);
  if (rating !== undefined && (!Number.isInteger(r) || r < 1 || r > 10)) {
    return res.status(400).json({ error: 'rating must be a whole number from 1 to 10' });
  }
  const { rows } = await db.query(
    `INSERT INTO players (name, position, club, age, rating, notes)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [name, position, club || null, age || null, rating ?? null, notes || null],
  );
  await cache.del(CACHE_KEY);
  res.status(201).json(rows[0]);
});

app.delete('/api/players/:id', async (req, res) => {
  const { rowCount } = await db.query('DELETE FROM players WHERE id = $1', [req.params.id]);
  await cache.del(CACHE_KEY);
  res.status(rowCount ? 204 : 404).end();
});

// A tiny page so you can use it from the browser.
app.get('/', (_req, res) => res.type('html').send(PAGE));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message });
});

await cache.connect();
const server = app.listen(PORT, () => console.log(`Scout API listening on port ${PORT}`));

// `docker compose stop` sends SIGTERM: close connections cleanly.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    console.log(`${sig} received, shutting down`);
    server.close(async () => {
      await Promise.allSettled([db.end(), cache.quit()]);
      process.exit(0);
    });
  });
}

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Scout Desk</title>
<style>
  body{font-family:system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#1a1a1a}
  h1{margin-bottom:.2rem} .src{font-size:.85rem;color:#666}
  table{width:100%;border-collapse:collapse;margin:1rem 0}
  th,td{text-align:left;padding:.45rem;border-bottom:1px solid #ddd}
  form{display:grid;grid-template-columns:1fr 1fr;gap:.5rem;margin-top:1rem}
  input,textarea,button{font:inherit;padding:.45rem} textarea,button{grid-column:span 2}
  button{background:#14532d;color:#fff;border:0;border-radius:4px;cursor:pointer}
</style></head><body>
<h1>Scout Desk</h1>
<div class="src" id="src"></div>
<table><thead><tr><th>Player</th><th>Pos</th><th>Club</th><th>Age</th><th>Rating</th><th>Notes</th></tr></thead>
<tbody id="rows"></tbody></table>
<h2>Add a report</h2>
<form id="f">
  <input name="name" placeholder="Name" required>
  <input name="position" placeholder="Position (e.g. GK, CM)" required>
  <input name="club" placeholder="Club">
  <input name="age" type="number" min="5" max="50" placeholder="Age">
  <input name="rating" type="number" min="1" max="10" placeholder="Rating 1-10">
  <textarea name="notes" rows="3" placeholder="Notes"></textarea>
  <button>Save report</button>
</form>
<script>
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function load() {
  const r = await fetch('/api/players').then((r) => r.json());
  document.getElementById('src').textContent = 'Loaded from: ' + r.source;
  document.getElementById('rows').innerHTML = r.players.map((p) =>
    '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.position) + '</td><td>' + esc(p.club) +
    '</td><td>' + esc(p.age) + '</td><td>' + esc(p.rating) + '</td><td>' + esc(p.notes) + '</td></tr>').join('');
}
document.getElementById('f').onsubmit = async (e) => {
  e.preventDefault();
  const body = Object.fromEntries([...new FormData(e.target)].filter(([, v]) => v !== ''));
  for (const k of ['age', 'rating']) if (body[k]) body[k] = Number(body[k]);
  const r = await fetch('/api/players', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) return alert((await r.json()).error);
  e.target.reset(); load();
};
load();
</script></body></html>`;
