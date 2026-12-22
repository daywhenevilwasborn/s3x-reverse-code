-- An agent's memory as the night left it (cardinal/memory-sleep.ts): the owner's corrections with their near copies
-- folded into one line, how often each came back, when last. Derived from agent_feedback, rebuilt every night.
CREATE TABLE agent_memory (
  agent_id   INTEGER PRIMARY KEY,
  lines      TEXT NOT NULL DEFAULT '[]',
  sources    INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
