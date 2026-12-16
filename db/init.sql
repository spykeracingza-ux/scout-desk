CREATE TABLE IF NOT EXISTS players (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  position   TEXT NOT NULL,
  club       TEXT,
  age        INT,
  rating     INT CHECK (rating BETWEEN 1 AND 10),
  notes      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO players (name, position, club, age, rating, notes) VALUES
  ('Sample Keeper',  'GK', 'Demo FC U12', 11, 8, 'Strong 1v1, good distribution'),
  ('Sample Winger',  'RW', 'Demo FC U12', 11, 7, 'Quick, final ball needs work'),
  ('Sample Striker', 'ST', 'Demo United', 12, 6, 'Good movement in the box');