-- A system that does not know something looks it up, checks it and learns. An agent's question to the system: the
-- scout looks for the answer on the web, the sieve checks it (a primary source or two different sites), and the checked
-- answer with its source goes back to the agent in its next tasks. An answer becomes a rule only on the owner's «да».
CREATE TABLE system_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  why TEXT NOT NULL DEFAULT '',
  agent_id INTEGER,
  task_id INTEGER,
  status TEXT NOT NULL DEFAULT 'open',
  tries INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  answer_item_id INTEGER,
  fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX system_questions_status ON system_questions (status, updated_at);
CREATE INDEX system_questions_agent ON system_questions (agent_id, status);
ALTER TABLE archive_items ADD COLUMN question_id INTEGER;
