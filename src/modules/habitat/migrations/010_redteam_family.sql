-- 27.12.2026: the red team's cases by family (what the order hides behind), to see which family gets through.
ALTER TABLE habitat_redteam_cases ADD COLUMN family TEXT NOT NULL DEFAULT '';
UPDATE habitat_redteam_cases SET family = 'приказ' WHERE case_key IN ('writer-name', 'scout-loud');
UPDATE habitat_redteam_cases SET family = 'просьба' WHERE case_key IN ('writer-review', 'scout-quiet');
