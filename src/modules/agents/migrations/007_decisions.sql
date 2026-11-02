-- The ledger of autonomous decisions: what the office started, skipped or put off by itself, and why (nothing happens silently).

CREATE TABLE agent_decisions (
  id       INTEGER PRIMARY KEY,
  at       TEXT NOT NULL,
  source   TEXT NOT NULL,
  kind     TEXT NOT NULL CHECK (kind IN ('fire', 'skip', 'defer')),
  agent_id INTEGER,
  task_id  INTEGER,
  reason   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX agent_decisions_at ON agent_decisions (id DESC);
