-- Scout: ideas the office proposes by itself, each with the reason. Nothing starts until the person approves; a dismissed idea is never proposed again.

CREATE TABLE agent_proposals (
  id          INTEGER PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  agent_id    INTEGER NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  brief       TEXT NOT NULL DEFAULT '',
  why         TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'dismissed')),
  created_at  TEXT NOT NULL
);
