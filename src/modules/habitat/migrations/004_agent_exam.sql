-- 13.12.2026: the agents' own exam (agent-exam.ts). A frozen set of past leads, each written twice by the same writer on
-- the same engine: with everything the system learned (corrections, rules, «сейчас», precedents) and bare (role and task
-- only). The two keys grade every draft blind, the code checks count their remarks. The weekly difference is the proof
-- that the system learns, not that the model changed.
CREATE TABLE habitat_agent_exam_items (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL,
  outbox_id INTEGER NOT NULL,
  lead_id INTEGER NOT NULL,
  verdict TEXT NOT NULL,
  problem TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (agent_id, outbox_id)
);
CREATE TABLE habitat_agent_exam_runs (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE habitat_agent_exam_answers (
  run_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  mode TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  checks TEXT NOT NULL DEFAULT '',
  p_llivel REAL,
  p_eye REAL,
  declined INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, item_id, mode)
);
