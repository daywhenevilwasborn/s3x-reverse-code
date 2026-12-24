-- 23.12.2026: exams that can be believed. The agents' exam gets sets: set 1 froze the lead's data as the writers saw it
-- on 13.12, the work moved on, and the run of 20.12 graded both sides 0. A run is compared only within its own set.
-- `ready` = the subject and first sentence the code made for the lead, as in work.
ALTER TABLE habitat_agent_exam_items ADD COLUMN set_no INTEGER NOT NULL DEFAULT 1;
ALTER TABLE habitat_agent_exam_items ADD COLUMN ready TEXT NOT NULL DEFAULT '';
ALTER TABLE habitat_agent_exam_runs ADD COLUMN set_no INTEGER NOT NULL DEFAULT 1;
-- A rule's test replays its case several times on each side: one replay was a coin (rule 2 on one case: 1 mistake
-- without the rule on 14.12, none on 21.12). How many replays each side had, and in how many the mistake was there.
ALTER TABLE habitat_rule_tests ADD COLUMN with_runs INTEGER;
ALTER TABLE habitat_rule_tests ADD COLUMN with_bad INTEGER;
ALTER TABLE habitat_rule_tests ADD COLUMN bare_runs INTEGER;
ALTER TABLE habitat_rule_tests ADD COLUMN bare_bad INTEGER;
