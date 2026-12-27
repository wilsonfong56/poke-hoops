-- Friend leagues: a name and an invite code; members compare their ranked daily runs.
-- The code is the league's id: 6 characters from an alphabet without look-alikes (no 0/O, 1/I/L).
CREATE TABLE leagues (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  created_by  TEXT NOT NULL REFERENCES players(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX leagues_creator ON leagues (created_by);

CREATE TABLE league_members (
  league_id  TEXT NOT NULL REFERENCES leagues(id),
  player_id  TEXT NOT NULL REFERENCES players(id),
  joined_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (league_id, player_id)
);
CREATE INDEX league_members_player ON league_members (player_id);
