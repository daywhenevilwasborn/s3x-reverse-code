-- Conveyors: a chain of agents. The next stage starts by itself with the result of the previous one.

CREATE TABLE agent_pipelines (
  id          INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  about       TEXT NOT NULL DEFAULT '',
  steps       TEXT NOT NULL DEFAULT '[]',
  sort        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE agent_runs (
  id          INTEGER PRIMARY KEY,
  pipeline_id INTEGER NOT NULL REFERENCES agent_pipelines (id) ON DELETE CASCADE,
  input       TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX agent_runs_pipeline ON agent_runs (pipeline_id, id);

ALTER TABLE agent_tasks ADD COLUMN run_id INTEGER;
ALTER TABLE agent_tasks ADD COLUMN stage INTEGER NOT NULL DEFAULT 0;
