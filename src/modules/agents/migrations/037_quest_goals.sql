-- A quest names what closes it (cardinal/quest-goals.ts): «job:<id>» = a broken job of job_health works again,
-- «drive:<id>» = a deficit of drives.ts at its set point; '' = not looked at yet, 'none' = nothing to check by code,
-- 'off' = the owner undid a closing, so the system does not close it again.
ALTER TABLE archive_quests ADD COLUMN goal TEXT NOT NULL DEFAULT '';
-- when the goal was first seen reached; it closes the quest after it held a day
ALTER TABLE archive_quests ADD COLUMN goal_seen_at TEXT;
-- who closed it: '' = the owner's «да» and a terminal's mark, 'goal' = the system by its goal, 'terminal' = a terminal that found it done
ALTER TABLE archive_quests ADD COLUMN closed_by TEXT NOT NULL DEFAULT '';
