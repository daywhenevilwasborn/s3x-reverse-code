-- 13.12.2026: the trust ladder's breaks (trust.ts): the owner rejected or undid an office agent's action. Kept apart from
-- pending_actions (whose finished rows the owner may clear): a break must not vanish with them.
CREATE TABLE agent_trust_breaks (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  why TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX agent_trust_breaks_agent ON agent_trust_breaks (agent_id, at);
