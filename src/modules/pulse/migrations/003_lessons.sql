-- What the office learned from its own paper trades (the Reviewer writes them; the Trader reads them before every run).
CREATE TABLE pulse_lessons (
  id         INTEGER PRIMARY KEY,
  at         TEXT    NOT NULL,
  -- one rule in plain words, e.g. «монеты с инсайдерами > 20% закрывались в минус: не входить»
  text       TEXT    NOT NULL,
  -- the checklist rule it is about, if any
  rule       TEXT,
  -- the trades it came from (JSON array of ids)
  trades     TEXT    NOT NULL DEFAULT '[]',
  by         TEXT    NOT NULL DEFAULT 'pulse-reviewer',
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
CREATE INDEX pulse_lessons_active ON pulse_lessons (active, at);
