-- Links between agents, scope (brand / client / shared), knowledge files, LLM engines with failover.

ALTER TABLE agents ADD COLUMN feeds TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agents ADD COLUMN scope TEXT NOT NULL DEFAULT 'shared';
ALTER TABLE agents ADD COLUMN files TEXT NOT NULL DEFAULT '[]';

ALTER TABLE agent_tasks ADD COLUMN log TEXT NOT NULL DEFAULT '';

CREATE TABLE agent_engines (
  slot           INTEGER PRIMARY KEY CHECK (slot BETWEEN 1 AND 6),
  name           TEXT    NOT NULL,
  base_url       TEXT    NOT NULL,
  model          TEXT    NOT NULL,
  priority       INTEGER NOT NULL DEFAULT 10,
  enabled        INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  cooldown_until TEXT,
  last_error     TEXT    NOT NULL DEFAULT '',
  ok_count       INTEGER NOT NULL DEFAULT 0,
  fail_count     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE agent_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
