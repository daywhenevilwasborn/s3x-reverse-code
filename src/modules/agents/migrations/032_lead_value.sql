-- 13.12.2026: the lead value model (lead-value.ts): which leads answer a letter. Trained only when enough leads answered
-- (8 or more); until then it waits and says how many answers it still needs. Kept with its own quality on held-out leads.
CREATE TABLE lead_value_models (
  id INTEGER PRIMARY KEY,
  trained_at TEXT NOT NULL,
  rows INTEGER NOT NULL,
  positives INTEGER NOT NULL,
  auc REAL,
  features TEXT NOT NULL,
  weights TEXT NOT NULL,
  engine TEXT NOT NULL DEFAULT ''
);
