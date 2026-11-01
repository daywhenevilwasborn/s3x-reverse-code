-- Resume: a task keeps the conversation it had reached, so a closed app (or a switched-off PC) continues from there.

ALTER TABLE agent_tasks ADD COLUMN checkpoint TEXT NOT NULL DEFAULT '';
