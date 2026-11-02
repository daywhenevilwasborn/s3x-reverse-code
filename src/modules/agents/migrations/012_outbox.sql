-- Outgoing letters: one mailbox per region (us = Proton, pl = Outlook) and the queue of finished drafts.
-- The password of a mailbox is NOT here: it lives in the encrypted secret store (mail.pass.<region>), typed by the owner.

CREATE TABLE agent_mailboxes (
  region      TEXT PRIMARY KEY CHECK (region IN ('us', 'pl')),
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

CREATE TABLE agent_outbox (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  region     TEXT NOT NULL CHECK (region IN ('us', 'pl')),
  lead_id    INTEGER NOT NULL,
  task_id    INTEGER,
  to_addr    TEXT NOT NULL,
  subject    TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL,
  -- ready = passed the style check, may go by itself; held = has remarks, only by hand; sent / failed / skipped
  status     TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'held', 'sent', 'failed', 'skipped')),
  issues     TEXT NOT NULL DEFAULT '',
  error      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  sent_at    TEXT
);
CREATE UNIQUE INDEX agent_outbox_lead ON agent_outbox (lead_id);
CREATE INDEX agent_outbox_status ON agent_outbox (region, status, id);
