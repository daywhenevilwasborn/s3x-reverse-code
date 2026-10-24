-- Message templates for outreach: several variants per template, one language each.

CREATE TABLE templates (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  purpose    TEXT NOT NULL CHECK (purpose IN ('initial', 'followup')),
  language   TEXT NOT NULL CHECK (language IN ('pl', 'en', 'ru')),
  channel    TEXT CHECK (channel IN ('facebook', 'instagram', 'email', 'useme', 'other')),
  notes      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE template_variants (
  id          INTEGER PRIMARY KEY,
  template_id INTEGER NOT NULL REFERENCES templates (id) ON DELETE CASCADE,
  label       TEXT    NOT NULL,
  body        TEXT    NOT NULL,
  sort        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX template_variants_template ON template_variants (template_id, sort);
