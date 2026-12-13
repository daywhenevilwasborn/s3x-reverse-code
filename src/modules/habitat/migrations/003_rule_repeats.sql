-- 13.12.2026: a rule is also measured by the mistake it was made against. A new lesson of the same agent that says
-- what an active rule already says means the agent made that mistake again under the rule: one repeat against the
-- rule. Two repeats: the rule did not work — the new lesson goes to the keys as its replacement.
ALTER TABLE habitat_rules ADD COLUMN repeats INTEGER NOT NULL DEFAULT 0;
ALTER TABLE habitat_rules ADD COLUMN repeat_at TEXT;
-- the rule a lesson repeated (closed as a repeat), or the rule it would replace (sent to the keys)
ALTER TABLE habitat_lessons ADD COLUMN repeat_of INTEGER;
ALTER TABLE habitat_lessons ADD COLUMN replaces INTEGER;
