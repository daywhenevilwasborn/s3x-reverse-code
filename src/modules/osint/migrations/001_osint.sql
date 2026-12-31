-- What «Разведка» found out about a site or a company: the facts with their sources, what the code made of them, and the
-- owner's own note. One row per subject; looking again replaces the facts and keeps the note.

CREATE TABLE osint_cases (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('site', 'company', 'name')),
  -- the one spelling of the subject: a host, «KRS 0000000000», «PL0000000000» or a name
  subject    TEXT NOT NULL,
  title      TEXT NOT NULL,
  lon        REAL,
  lat        REAL,
  note       TEXT NOT NULL DEFAULT '',
  -- JSON: CaseFact[], CaseFlag[], the names of the sources that did not answer
  facts      TEXT NOT NULL DEFAULT '[]',
  flags      TEXT NOT NULL DEFAULT '[]',
  silent     TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  UNIQUE (kind, subject)
);

-- The lists of the map that change once a week (cables, data centres): kept over a restart, because their sources give
-- such a large list only once an hour. One row per layer, replaced when it is read again.
CREATE TABLE osint_lists (
  layer   TEXT PRIMARY KEY,
  read_at TEXT NOT NULL,
  -- JSON: LayerData
  data    TEXT NOT NULL
);
