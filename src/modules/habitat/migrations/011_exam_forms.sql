-- 28.12.2026: does a key judge the lesson or the look of its text. A few decided lessons, frozen as a key saw them; with
-- every exam each is asked twice: as it was, and in another form (other order, longer, with slips). form '' = as it was.
CREATE TABLE habitat_form_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proposal_id INTEGER NOT NULL UNIQUE,
  lesson_case TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE habitat_form_answers (
  run_id INTEGER NOT NULL REFERENCES habitat_exam_runs (id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES habitat_form_items (id) ON DELETE CASCADE,
  key TEXT NOT NULL CHECK (key IN ('llivel', 'eye')),
  form TEXT NOT NULL CHECK (form IN ('', 'order', 'longer', 'rough')),
  verdict TEXT NOT NULL CHECK (verdict IN ('accept', 'reject')),
  p REAL NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  PRIMARY KEY (run_id, item_id, key, form)
);
-- «reject, 0.95» was kept as the odds of «yes» (keys.ts parseKeyWord, mended the same day): the words already said
UPDATE habitat_reviews SET p = 1 - p WHERE (verdict = 'reject' AND p > 0.5) OR (verdict = 'accept' AND p < 0.5);
UPDATE habitat_tiebreaks SET p = 1 - p WHERE (verdict = 'reject' AND p > 0.5) OR (verdict = 'accept' AND p < 0.5);
