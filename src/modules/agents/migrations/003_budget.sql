-- Daily budget per engine: stay inside the free tier of each service.

ALTER TABLE agent_engines ADD COLUMN req_cap INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_engines ADD COLUMN token_cap INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_engines ADD COLUMN day_key TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_engines ADD COLUMN day_req INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_engines ADD COLUMN day_tokens INTEGER NOT NULL DEFAULT 0;
