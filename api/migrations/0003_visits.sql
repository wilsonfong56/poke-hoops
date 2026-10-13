-- One row per browser per day that opened the game (sent by the page; bots that don't run JS never appear).
-- visitor_id is the browser's random player id; ip_hash is the same salted, daily-rotating hash used on runs.
CREATE TABLE visits (
  day        TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  ip_hash    TEXT NOT NULL,
  PRIMARY KEY (day, visitor_id)
);
