-- A dossier can be about a person's public trail too. The list of kinds stands in a CHECK, so the table is made anew;
-- the checks are copied first, because dropping the old cases would take their rows away with them.
CREATE TABLE osint_cases_new (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('site', 'company', 'name', 'person')),
  -- the one spelling of the subject: a host, «KRS 0000000000», «PL0000000000», a name, or «@nick»
  subject    TEXT NOT NULL,
  title      TEXT NOT NULL,
  lon        REAL,
  lat        REAL,
  note       TEXT NOT NULL DEFAULT '',
  facts      TEXT NOT NULL DEFAULT '[]',
  flags      TEXT NOT NULL DEFAULT '[]',
  silent     TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  UNIQUE (kind, subject)
);
INSERT INTO osint_cases_new (id, kind, subject, title, lon, lat, note, facts, flags, silent, created_at, checked_at)
  SELECT id, kind, subject, title, lon, lat, note, facts, flags, silent, created_at, checked_at FROM osint_cases;

CREATE TABLE osint_checks_new (
  url        TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  case_id    INTEGER NOT NULL REFERENCES osint_cases_new(id) ON DELETE CASCADE,
  checked_at TEXT NOT NULL
);
INSERT INTO osint_checks_new (url, title, case_id, checked_at) SELECT url, title, case_id, checked_at FROM osint_checks;

DROP TABLE osint_checks;
DROP TABLE osint_cases;
ALTER TABLE osint_cases_new RENAME TO osint_cases;
ALTER TABLE osint_checks_new RENAME TO osint_checks;
CREATE INDEX osint_checks_case ON osint_checks (case_id);
