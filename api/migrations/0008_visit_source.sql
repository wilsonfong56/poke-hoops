-- Where a visit came from: a ?ref= tag on a link we posted (e.g. "reddit", "card" for a share card), or the
-- referring site's host name. NULL = the browser didn't say (typed the address, an app, or before this column).
ALTER TABLE visits ADD COLUMN source TEXT;
