-- Ranked playoffs are played by the server when the lineup is locked (src/playoffs.ts), from a random seed it keeps,
-- so a playoff record can't be faked. NULL on runs finished before this change.
ALTER TABLE runs ADD COLUMN playoff_seed INTEGER;
ALTER TABLE runs ADD COLUMN playoff_wins INTEGER;     -- the playoff record leaves out the Play-In, so a perfect run is 16-0
ALTER TABLE runs ADD COLUMN playoff_losses INTEGER;
ALTER TABLE runs ADD COLUMN playoff_rounds INTEGER;   -- rounds played, Play-In included (1-5)
ALTER TABLE runs ADD COLUMN champion INTEGER;         -- 1 = won the Finals
ALTER TABLE runs ADD COLUMN playoffs TEXT;            -- every opponent and game (src/playoffs.ts PlayoffRound[] as JSON), for replays
-- The 16-0 club: every perfect run.
CREATE INDEX runs_perfect ON runs (day) WHERE champion = 1 AND playoff_losses = 0;
