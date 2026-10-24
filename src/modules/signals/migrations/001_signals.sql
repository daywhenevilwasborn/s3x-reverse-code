-- Signals: events received from the inbound feed, the local webhook and the app itself.

CREATE TABLE signals (
  id          INTEGER PRIMARY KEY,
  source      TEXT    NOT NULL CHECK (source IN ('feed', 'webhook', 'system')),
  -- id given by the sender; NULLs never collide, so events without an id are always stored
  external_id TEXT,
  type        TEXT    NOT NULL,
  title       TEXT    NOT NULL,
  body        TEXT    NOT NULL DEFAULT '',
  url         TEXT,
  ts          TEXT    NOT NULL,
  received_at TEXT    NOT NULL,
  read        INTEGER NOT NULL DEFAULT 0 CHECK (read IN (0, 1)),
  UNIQUE (source, external_id)
);
CREATE INDEX signals_inbox ON signals (read, received_at DESC);
