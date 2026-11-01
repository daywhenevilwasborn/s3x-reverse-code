-- Live feed: what each agent does, step by step, and what it passes on.

CREATE TABLE agent_events (
  id         INTEGER PRIMARY KEY,
  task_id    INTEGER REFERENCES agent_tasks (id) ON DELETE CASCADE,
  agent_id   INTEGER NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  peer_id    INTEGER REFERENCES agents (id) ON DELETE SET NULL,
  kind       TEXT    NOT NULL,
  text       TEXT    NOT NULL,
  created_at TEXT    NOT NULL
);
CREATE INDEX agent_events_agent ON agent_events (agent_id, id);
CREATE INDEX agent_events_recent ON agent_events (id);
