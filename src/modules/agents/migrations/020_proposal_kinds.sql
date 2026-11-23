-- 22.11.2026 (StarNet parity, block 3): the office's proposals are of three kinds now.
--   idea     — what it was: a job the office proposes by itself (approve = the task is queued)
--   lesson   — what a run that went wrong should teach its agent (approve = a correction in the agent's brief)
--   question — the agent asks the owner instead of guessing (2–3 options; the answer resumes the task where it stopped)

ALTER TABLE agent_proposals ADD COLUMN kind TEXT NOT NULL DEFAULT 'idea';
ALTER TABLE agent_proposals ADD COLUMN options TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_proposals ADD COLUMN task_id INTEGER;
