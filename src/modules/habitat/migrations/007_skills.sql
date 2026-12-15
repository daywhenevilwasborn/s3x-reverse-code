-- 15.12.2026: the book of an agent's working moves (habitat/skills.ts): what the owner praised becomes a line in the
-- book, and each line keeps its own count of the tasks it helped and hurt; lines are added and retired, never rewritten.
CREATE TABLE habitat_skills (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id    INTEGER NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  text        TEXT    NOT NULL,
  title       TEXT    NOT NULL DEFAULT '',
  feedback_id INTEGER UNIQUE,
  task_id     INTEGER,
  helpful     INTEGER NOT NULL DEFAULT 1,
  harmful     INTEGER NOT NULL DEFAULT 0,
  status      TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL
);
CREATE INDEX habitat_skills_agent ON habitat_skills (agent_id, status);

-- which lines a task's card carried: the owner's mark on the task is credited to them
CREATE TABLE habitat_skill_uses (
  task_id  INTEGER NOT NULL,
  skill_id INTEGER NOT NULL REFERENCES habitat_skills (id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, skill_id)
);
