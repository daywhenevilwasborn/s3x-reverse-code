-- Agent office: one agent = one role. Tasks are queued for it; feedback sharpens it.

CREATE TABLE agents (
  id          INTEGER PRIMARY KEY,
  slug        TEXT    NOT NULL UNIQUE,
  name        TEXT    NOT NULL,
  department  TEXT    NOT NULL,
  role        TEXT    NOT NULL,
  goal        TEXT    NOT NULL DEFAULT '',
  rules       TEXT    NOT NULL DEFAULT '',
  tools       TEXT    NOT NULL DEFAULT '[]',
  skills      TEXT    NOT NULL DEFAULT '[]',
  outbound    INTEGER NOT NULL DEFAULT 0 CHECK (outbound IN (0, 1)),
  sort        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE agent_tasks (
  id          INTEGER PRIMARY KEY,
  agent_id    INTEGER NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  title       TEXT    NOT NULL,
  brief       TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting', 'done', 'failed')),
  result      TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL
);
CREATE INDEX agent_tasks_agent ON agent_tasks (agent_id, status);

CREATE TABLE agent_feedback (
  id          INTEGER PRIMARY KEY,
  agent_id    INTEGER NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  task_id     INTEGER REFERENCES agent_tasks (id) ON DELETE SET NULL,
  verdict     TEXT    NOT NULL CHECK (verdict IN ('good', 'bad')),
  note        TEXT    NOT NULL,
  created_at  TEXT    NOT NULL
);
CREATE INDEX agent_feedback_agent ON agent_feedback (agent_id, id);
