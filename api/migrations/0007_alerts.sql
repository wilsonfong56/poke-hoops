-- One row per alert sent, so the hourly breakout check emails at most once per day (see src/alerts.ts).
CREATE TABLE alerts (
  day     TEXT NOT NULL,
  kind    TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (day, kind)
);
