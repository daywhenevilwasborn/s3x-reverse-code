-- Layers: real results of the world add experience (a sent letter, a reply, a deal); the owner may open a layer by hand (a permit).

CREATE TABLE agent_xp (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  delta    INTEGER NOT NULL,
  reason   TEXT NOT NULL DEFAULT '',
  -- one reward per event: the same letter or reply is never counted twice
  ekey     TEXT NOT NULL UNIQUE,
  at       TEXT NOT NULL
);
CREATE INDEX agent_xp_agent ON agent_xp (agent_id);

CREATE TABLE agent_grants (
  agent_id INTEGER PRIMARY KEY REFERENCES agents (id) ON DELETE CASCADE,
  layer    INTEGER NOT NULL CHECK (layer BETWEEN 0 AND 5),
  at       TEXT NOT NULL
);
