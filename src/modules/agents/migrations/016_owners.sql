-- Two computers on one office: an agent belongs to a member ('' = the main computer), and a task is claimed by
-- exactly one computer before it runs, so two Claude never do the same task twice.

ALTER TABLE agents ADD COLUMN owner TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_tasks ADD COLUMN claimed_by TEXT NOT NULL DEFAULT '';
