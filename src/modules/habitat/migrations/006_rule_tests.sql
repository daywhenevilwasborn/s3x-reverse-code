-- 14.12.2026: every rule's test (rule-tests.ts). Weekly, the case the rule was made against is replayed twice on the same
-- engine — with all the agent's rules and without this one — and the code's own checks (links nobody read, figures the
-- sources do not hold) judge both answers. A rule whose last test failed is not made proven by the guard.
CREATE TABLE habitat_rule_test_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  holds INTEGER NOT NULL DEFAULT 0,
  quiet INTEGER NOT NULL DEFAULT 0,
  broken INTEGER NOT NULL DEFAULT 0,
  no_case INTEGER NOT NULL DEFAULT 0,
  unanswered INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE habitat_rule_tests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES habitat_rule_test_runs (id) ON DELETE CASCADE,
  rule_id INTEGER NOT NULL REFERENCES habitat_rules (id) ON DELETE CASCADE,
  case_task INTEGER,
  verdict TEXT NOT NULL CHECK (verdict IN ('holds', 'quiet', 'broken', 'no_case', 'unanswered')),
  with_issues INTEGER,
  bare_issues INTEGER,
  note TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  with_answer TEXT NOT NULL DEFAULT '',
  bare_answer TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL
);
CREATE INDEX habitat_rule_tests_rule ON habitat_rule_tests (rule_id, id);
CREATE INDEX habitat_rule_tests_run ON habitat_rule_tests (run_id);
