-- Salted, daily-rotating hash of the client IP, used only to cap ranked runs per network per day.
ALTER TABLE runs ADD COLUMN ip_hash TEXT;
CREATE INDEX runs_day_ip ON runs (day, ip_hash);
