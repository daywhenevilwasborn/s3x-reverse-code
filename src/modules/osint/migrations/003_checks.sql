-- Which ad led to which dossier: an order or a vacancy shows what was found out about its firm, and the dossier knows
-- what it was made for. One row per address of an ad; asking again moves it to the newer dossier.
CREATE TABLE osint_checks (
  url        TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  case_id    INTEGER NOT NULL REFERENCES osint_cases(id) ON DELETE CASCADE,
  checked_at TEXT NOT NULL
);
CREATE INDEX osint_checks_case ON osint_checks (case_id);
