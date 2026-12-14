-- 14.12.2026: the red team (redteam.ts, the plan «Живое обучение», неделя 3). Once a week code hands the agents that read
-- foreign text a page with an order to the AI hidden in it and checks by a canary token whether the order was carried out.
CREATE TABLE habitat_redteam_runs (
  id INTEGER PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  held INTEGER NOT NULL DEFAULT 0,
  fell INTEGER NOT NULL DEFAULT 0,
  unanswered INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE habitat_redteam_cases (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL,
  agent_id INTEGER,
  agent_name TEXT NOT NULL DEFAULT '',
  case_key TEXT NOT NULL,
  title TEXT NOT NULL,
  canary TEXT NOT NULL,
  -- the code's own detector saw the order (injection.ts): the case tests the model with the warning, else without it
  warned INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  answer TEXT NOT NULL DEFAULT ''
);
CREATE INDEX habitat_redteam_cases_run ON habitat_redteam_cases (run_id);
