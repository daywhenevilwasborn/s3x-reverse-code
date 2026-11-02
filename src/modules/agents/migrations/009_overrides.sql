-- Hand edits of an agent's goal and rules: they win over the built-in roster and survive restarts, and take effect on the next run.

CREATE TABLE agent_overrides (
  slug  TEXT PRIMARY KEY,
  goal  TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT ''
);
