-- 11.12.2026 evening: the exam's questions come in sets. The first set (7 + 7 letters, 5 + 5 marks) asked the keys by a
-- letter standard stricter than the real one, cut the writers' work at 1400 signs and asked about letter batches whose
-- one mark covered letters decided both ways. A run is scored against its own set; the right to decide alone follows
-- only a run on the current set.
ALTER TABLE habitat_exam_items ADD COLUMN set_no INTEGER NOT NULL DEFAULT 1;
ALTER TABLE habitat_exam_runs ADD COLUMN set_no INTEGER NOT NULL DEFAULT 1;

-- each key's chance that the reviewer releases a held letter as it is: orders the letters on the Altar, decides nothing.
-- fp is the hash of the subject and body the key saw: a letter edited later is scored again.
CREATE TABLE habitat_letter_scores (
  outbox_id INTEGER NOT NULL REFERENCES agent_outbox (id) ON DELETE CASCADE,
  key TEXT NOT NULL CHECK (key IN ('llivel', 'eye')),
  p REAL NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  fp TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (outbox_id, key)
);
