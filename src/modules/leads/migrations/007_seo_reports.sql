-- claude-seo looks at a lead's site (20.11.2026): page checks and AI-readiness checks, kept as JSON, newest wins.
CREATE TABLE seo_reports (
  id      INTEGER PRIMARY KEY,
  lead_id INTEGER,
  url     TEXT NOT NULL,
  at      TEXT NOT NULL,
  report  TEXT NOT NULL
);
CREATE INDEX seo_reports_lead ON seo_reports (lead_id, at);
