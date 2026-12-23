-- 23.12.2026: who let a letter go, when, and what exactly they let go (its address, subject and text, as JSON). Until
-- now a released letter kept no trace of its release unless it had remarks, and the address could still change at the
-- send with nobody asked. The letter's dossier compares what was let go with what went; a letter the owner let go
-- whose address then changes waits for him again (outbox.ts send).
ALTER TABLE agent_outbox ADD COLUMN approved_by TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_outbox ADD COLUMN approved_at TEXT;
ALTER TABLE agent_outbox ADD COLUMN approved TEXT NOT NULL DEFAULT '';
