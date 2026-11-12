-- The caller's brief written by the office's coach, its review (agents are trusted only after their briefs keep passing),
-- an agent's flag (not a company to call, and why), and the link to the same company in the general leads list.
ALTER TABLE fo_prospects ADD COLUMN brief TEXT NOT NULL DEFAULT '';
-- '' none, draft (waits for a look), ok (checked), bad (rejected: the coach learns from it)
ALTER TABLE fo_prospects ADD COLUMN brief_state TEXT NOT NULL DEFAULT '';
ALTER TABLE fo_prospects ADD COLUMN brief_by TEXT NOT NULL DEFAULT '';
ALTER TABLE fo_prospects ADD COLUMN flag TEXT NOT NULL DEFAULT '';
ALTER TABLE fo_prospects ADD COLUMN lead_id INTEGER;
-- who changed the status last: owner, caller (the friend's workplace), agent, leads (mirrored from the leads list)
ALTER TABLE fo_prospects ADD COLUMN status_by TEXT NOT NULL DEFAULT '';
