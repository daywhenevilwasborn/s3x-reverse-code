-- Skill ladder: a job done by hand three times without a complaint is offered as a daily routine; approved ones live here.

CREATE TABLE agent_routines (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id   INTEGER NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  brief      TEXT NOT NULL DEFAULT '',
  every      TEXT NOT NULL DEFAULT 'daily',
  on_        INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (agent_id, title)
);
