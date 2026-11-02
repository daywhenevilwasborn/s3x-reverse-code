-- Each agent may name the engine it prefers (0 = the usual order); the others stay as fallback.

ALTER TABLE agents ADD COLUMN prefer_slot INTEGER NOT NULL DEFAULT 0;
