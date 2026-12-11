-- 11.12.2026: the habitat of S3X://SYSTEM (Lelouch: «чтобы автоматически это всё делалось и проверялось тобой или
-- глазом, а не совсем мной»). Two review keys judge the agents' lessons; a lesson both accept goes on trial in the
-- agent's brief, and a guard keeps it or rolls it back by the agent's next runs. The keys earn the right to decide
-- alone on an exam of past decisions (letters released or skipped, the owner's marks on tasks).

-- a rule the system learned for one agent: on trial, proven, or taken out (rolled back, vetoed, merged, idle)
CREATE TABLE habitat_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  proposal_id INTEGER UNIQUE REFERENCES agent_proposals (id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  why TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'trial' CHECK (status IN ('trial', 'proven', 'rolled', 'vetoed', 'merged', 'idle')),
  source TEXT NOT NULL DEFAULT 'keys' CHECK (source IN ('keys', 'owner')),
  trial_from TEXT NOT NULL,
  base_runs INTEGER NOT NULL DEFAULT 0,
  base_useful INTEGER NOT NULL DEFAULT 0,
  runs INTEGER NOT NULL DEFAULT 0,
  useful INTEGER NOT NULL DEFAULT 0,
  bad INTEGER NOT NULL DEFAULT 0,
  decided_at TEXT,
  decided_by TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX habitat_rules_agent ON habitat_rules (agent_id, status);

-- one key's word on one lesson (the key sees the evidence, never the other key's word). Proposal ids can come back
-- after a row is deleted (agent_proposals has no AUTOINCREMENT): words and lessons go with their proposal, so a new
-- lesson never inherits an old one's words.
CREATE TABLE habitat_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item TEXT NOT NULL DEFAULT 'lesson' CHECK (item = 'lesson'),
  item_id INTEGER NOT NULL REFERENCES agent_proposals (id) ON DELETE CASCADE,
  key TEXT NOT NULL CHECK (key IN ('llivel', 'eye')),
  verdict TEXT NOT NULL CHECK (verdict IN ('accept', 'reject')),
  p REAL NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  UNIQUE (item, item_id, key)
);

-- what became of a lesson the keys looked at: the pair's word, who decided, and whether the owner agreed with the pair
CREATE TABLE habitat_lessons (
  proposal_id INTEGER PRIMARY KEY REFERENCES agent_proposals (id) ON DELETE CASCADE,
  agent_id INTEGER NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  pair TEXT NOT NULL DEFAULT '' CHECK (pair IN ('', 'accept', 'reject', 'split')),
  tries INTEGER NOT NULL DEFAULT 0,
  decided_by TEXT NOT NULL DEFAULT '' CHECK (decided_by IN ('', 'keys', 'owner')),
  owner_verdict TEXT NOT NULL DEFAULT '',
  agreed INTEGER,
  owner_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- the frozen exam of the keys: real past decisions, chosen once so every run answers the same questions
CREATE TABLE habitat_exam_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  domain TEXT NOT NULL CHECK (domain IN ('letter', 'task')),
  ref_id INTEGER NOT NULL,
  truth INTEGER NOT NULL CHECK (truth IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (domain, ref_id)
);

CREATE TABLE habitat_exam_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT ''
);

CREATE TABLE habitat_exam_answers (
  run_id INTEGER NOT NULL REFERENCES habitat_exam_runs (id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES habitat_exam_items (id) ON DELETE CASCADE,
  key TEXT NOT NULL CHECK (key IN ('llivel', 'eye')),
  p REAL,
  reason TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  PRIMARY KEY (run_id, item_id, key)
);

-- the habitat's own stream: what the loop did, for the screen
CREATE TABLE habitat_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  agent_id INTEGER,
  ref TEXT NOT NULL DEFAULT ''
);
CREATE INDEX habitat_log_at ON habitat_log (at);

CREATE TABLE habitat_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
