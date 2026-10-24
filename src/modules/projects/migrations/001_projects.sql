-- Projects & orders with clients and a per-project timeline.

CREATE TABLE clients (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  contact     TEXT NOT NULL DEFAULT '',
  email       TEXT NOT NULL DEFAULT '',
  notes       TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE projects (
  id             INTEGER PRIMARY KEY,
  client_id      INTEGER REFERENCES clients (id) ON DELETE SET NULL,
  title          TEXT    NOT NULL,
  kind           TEXT    NOT NULL DEFAULT 'project' CHECK (kind IN ('project', 'order')),
  stage          TEXT    NOT NULL DEFAULT 'brief'
                         CHECK (stage IN ('brief', 'design', 'build', 'review', 'delivered', 'paid')),
  price_cents    INTEGER CHECK (price_cents IS NULL OR price_cents >= 0),
  currency       TEXT    NOT NULL DEFAULT 'PLN' CHECK (length(currency) = 3),
  deadline       TEXT,
  links          TEXT    NOT NULL DEFAULT '[]',
  payment_status TEXT    NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'partial', 'paid')),
  invoice_note   TEXT    NOT NULL DEFAULT '',
  notes          TEXT    NOT NULL DEFAULT '',
  search_text    TEXT    NOT NULL DEFAULT '',
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL
);
CREATE INDEX projects_stage ON projects (stage, deadline);
CREATE INDEX projects_client ON projects (client_id);

CREATE TABLE project_events (
  id         INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  at         TEXT    NOT NULL,
  kind       TEXT    NOT NULL CHECK (kind IN ('created', 'stage', 'payment', 'deadline', 'note')),
  params     TEXT    NOT NULL DEFAULT '{}',
  text       TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX project_events_project ON project_events (project_id, at);
