-- Finished quality checks: kept between runs so a new check of the same address can be compared with the one before it.

CREATE TABLE quality_reports (
  id          INTEGER PRIMARY KEY,
  target      TEXT    NOT NULL,
  kind        TEXT    NOT NULL CHECK (kind IN ('url', 'folder')),
  started_at  TEXT    NOT NULL,
  finished_at TEXT    NOT NULL,
  score       INTEGER NOT NULL,
  pages       INTEGER NOT NULL,
  files       INTEGER NOT NULL,
  rendered    INTEGER NOT NULL DEFAULT 0,
  counts      TEXT    NOT NULL,
  findings    TEXT    NOT NULL,
  previous    TEXT
);
CREATE INDEX quality_reports_target ON quality_reports (target, id DESC);
