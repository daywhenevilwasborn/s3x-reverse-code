-- Core tables shared by every module.

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Internal flags (templates seeded, demo loaded, last feed poll, ...).
CREATE TABLE app_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Log-style activity feed shown on the dashboard. Text is rendered from (kind, params) by the UI.
CREATE TABLE activity (
  id     INTEGER PRIMARY KEY,
  at     TEXT NOT NULL,
  module TEXT NOT NULL,
  kind   TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  ref_id INTEGER
);
CREATE INDEX activity_at ON activity (at DESC, id DESC);

-- ConfirmedAction queue: everything that writes on behalf of the assistant or reaches the outside
-- world waits here until the user clicks "confirm".
CREATE TABLE pending_actions (
  id          INTEGER PRIMARY KEY,
  kind        TEXT    NOT NULL,
  module      TEXT    NOT NULL,
  title       TEXT    NOT NULL,
  preview     TEXT    NOT NULL DEFAULT '',
  payload     TEXT    NOT NULL,
  outbound    INTEGER NOT NULL DEFAULT 0 CHECK (outbound IN (0, 1)),
  source      TEXT    NOT NULL CHECK (source IN ('user', 'assistant', 'system')),
  status      TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executing', 'done', 'failed', 'rejected')),
  note        TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL,
  decided_at  TEXT,
  executed_at TEXT,
  result      TEXT,
  error       TEXT
);
CREATE INDEX pending_actions_status ON pending_actions (status, created_at);

-- De-duplication of toast notifications fired by the scheduler.
CREATE TABLE notification_log (
  key      TEXT PRIMARY KEY,
  fired_at TEXT NOT NULL
);

-- Rows inserted by "Load demo data", so they can be removed again.
CREATE TABLE demo_records (
  table_name TEXT    NOT NULL,
  row_id     INTEGER NOT NULL,
  PRIMARY KEY (table_name, row_id)
);
