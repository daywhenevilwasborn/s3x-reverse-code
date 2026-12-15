-- 15.12.2026: new Florida companies from the state's corporate data files (finder/new-firms.ts), watched for their
-- first site. status: watch (looked for again later) | lead (became a lead) | gone (no site in time, or known) | undone.
CREATE TABLE finder_new_firms (
  number        TEXT    PRIMARY KEY,
  name          TEXT    NOT NULL,
  niche         TEXT    NOT NULL,
  city          TEXT    NOT NULL,
  file_date     TEXT    NOT NULL,
  found_at      TEXT    NOT NULL,
  checks        INTEGER NOT NULL DEFAULT 0,
  next_check_at TEXT    NOT NULL,
  site          TEXT,
  lead_id       INTEGER,
  status        TEXT    NOT NULL DEFAULT 'watch'
);
CREATE INDEX finder_new_firms_due ON finder_new_firms (status, next_check_at);
