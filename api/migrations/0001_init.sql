-- Poke Hoops daily leaderboard (SQLite / Cloudflare D1)

-- A browser is a player before accounts exist; account_id links it once they sign in.
CREATE TABLE players (
  id          TEXT PRIMARY KEY,              -- random UUID kept in the browser
  account_id  TEXT REFERENCES accounts(id),  -- NULL until sign-in
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Added later with sign-in.
CREATE TABLE accounts (
  id               TEXT PRIMARY KEY,
  provider         TEXT NOT NULL,            -- 'github' | 'google'
  provider_user_id TEXT NOT NULL,
  display_name     TEXT NOT NULL,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (provider, provider_user_id)
);

CREATE TABLE runs (
  id            TEXT PRIMARY KEY,
  player_id     TEXT NOT NULL REFERENCES players(id),
  day           TEXT NOT NULL,               -- 'YYYY-MM-DD' in UTC
  status        TEXT NOT NULL DEFAULT 'drafting',  -- 'drafting' | 'done'
  pg_id INTEGER, sg_id INTEGER, sf_id INTEGER, pf_id INTEGER, c_id INTEGER,  -- final positions
  rating        REAL,                        -- computed by the server, never sent by the browser
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at   TEXT,
  UNIQUE (player_id, day)                    -- one ranked run per player per day
);
CREATE INDEX runs_leaderboard ON runs (day, rating DESC);

-- Every spin the server dealt, rerolled ones included.
CREATE TABLE spins (
  id                 INTEGER PRIMARY KEY,
  run_id             TEXT NOT NULL REFERENCES runs(id),
  round              INTEGER NOT NULL,       -- 1..5
  gen                INTEGER NOT NULL,       -- 1..9
  offered            TEXT NOT NULL,          -- JSON array of the 6 Pokemon ids
  picked_pokemon_id  INTEGER,                -- set when the player takes one
  rerolled           INTEGER NOT NULL DEFAULT 0,  -- 1 once the player rerolled this spin away
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
-- At most one pick per round.
CREATE UNIQUE INDEX spins_one_pick_per_round ON spins (run_id, round) WHERE picked_pokemon_id IS NOT NULL;
-- At most one live (unpicked, not rerolled) spin per round, so two fast requests can't deal two rosters.
CREATE UNIQUE INDEX spins_one_open_per_round ON spins (run_id, round) WHERE picked_pokemon_id IS NULL AND rerolled = 0;

-- Leaderboard: ties share a rank.
-- SELECT RANK() OVER (ORDER BY rating DESC) AS rank, player_id, rating
-- FROM runs WHERE day = ? AND status = 'done'
-- ORDER BY rating DESC LIMIT 100;
