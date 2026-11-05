-- Several mailboxes per region (05.11): each free mailbox is a separate platform with its own small daily limit
-- (GMX, AOL for the USA; Interia, WP, Onet for Poland), so the region's day is the sum of its mailboxes.
-- The first mailbox of a region keeps the region as its id ('us', 'pl'): its password slot (mail.pass.us) and its
-- history stay as they were; extra ones are 'us.2'…'us.4', 'pl.2'…'pl.4'.

CREATE TABLE agent_mailboxes_new (
  id          TEXT PRIMARY KEY CHECK (id IN ('us', 'us.2', 'us.3', 'us.4', 'pl', 'pl.2', 'pl.3', 'pl.4')),
  region      TEXT NOT NULL CHECK (region IN ('us', 'pl')),
  preset      TEXT NOT NULL DEFAULT 'custom',
  host        TEXT NOT NULL DEFAULT '',
  port        INTEGER NOT NULL DEFAULT 587,
  secure      INTEGER NOT NULL DEFAULT 0 CHECK (secure IN (0, 1)),
  user        TEXT NOT NULL DEFAULT '',
  from_name   TEXT NOT NULL DEFAULT 'Lulu',
  from_email  TEXT NOT NULL DEFAULT '',
  per_day     INTEGER NOT NULL DEFAULT 5 CHECK (per_day BETWEEN 0 AND 100),
  enabled     INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  auto        INTEGER NOT NULL DEFAULT 0 CHECK (auto IN (0, 1)),
  verified_at TEXT,
  last_error  TEXT NOT NULL DEFAULT '',
  fails       INTEGER NOT NULL DEFAULT 0
);
INSERT INTO agent_mailboxes_new (id, region, preset, host, port, secure, user, from_name, from_email, per_day, enabled, auto, verified_at, last_error, fails)
  SELECT region, region, preset, host, port, secure, user, from_name, from_email, per_day, enabled, auto, verified_at, last_error, fails FROM agent_mailboxes;
DROP TABLE agent_mailboxes;
ALTER TABLE agent_mailboxes_new RENAME TO agent_mailboxes;

-- which mailbox a letter went from: its warm-up, its day and its bounces are counted per mailbox
ALTER TABLE agent_outbox ADD COLUMN mailbox TEXT;
UPDATE agent_outbox SET mailbox = region WHERE status = 'sent';
CREATE INDEX agent_outbox_mailbox ON agent_outbox (mailbox, status, sent_at);
