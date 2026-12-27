-- 27.12.2026: a refusal from the other side is not our breakage. 1 = the job cannot work because the other side closed
-- it, and that is confirmed (its own words); such a job is watched, not repaired (main/core/health.ts).
ALTER TABLE job_health ADD COLUMN outside INTEGER NOT NULL DEFAULT 0;
