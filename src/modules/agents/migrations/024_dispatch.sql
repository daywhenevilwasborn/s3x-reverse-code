-- S3X://SYSTEM's dispatcher (09.12.2026): what kind of work a task is, which engine and model gave its answer, and where
-- the task came from (REVERSE itself, or Llivel's / the Eye's terminal through the MCP door). The kind decides the order
-- of engines and the Claude model; the engine and the outcome make the quality ledger the next choice reads.
ALTER TABLE agent_tasks ADD COLUMN kind TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_tasks ADD COLUMN engine_slot INTEGER;
ALTER TABLE agent_tasks ADD COLUMN engine_model TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_tasks ADD COLUMN origin TEXT NOT NULL DEFAULT '';
CREATE INDEX agent_tasks_engine ON agent_tasks (engine_slot, updated_at);
