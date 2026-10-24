-- The Eye's decision journal: what it did on its own (reversible internal changes), with the data
-- needed to undo each one. Nothing outbound or irreversible is ever recorded here: it waits for a click.
CREATE TABLE decision_journal (
  id        INTEGER PRIMARY KEY,
  at        TEXT    NOT NULL,
  action_id INTEGER,
  kind      TEXT    NOT NULL,
  module    TEXT    NOT NULL,
  title     TEXT    NOT NULL,
  message   TEXT    NOT NULL DEFAULT '',
  level     INTEGER NOT NULL DEFAULT 0,
  undo      TEXT    NOT NULL DEFAULT 'null',
  status    TEXT    NOT NULL DEFAULT 'done' CHECK (status IN ('done', 'undone', 'failed')),
  undone_at TEXT
);
CREATE INDEX decision_journal_at ON decision_journal (id DESC);
