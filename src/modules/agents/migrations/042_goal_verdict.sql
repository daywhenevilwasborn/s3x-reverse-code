-- How a goal of the headquarters ended by its own sign of done: '' (no verdict), 'reached', 'partly', 'missed'.
-- «done» only says that its stages ran: two goals ended with nothing found and stood as finished (22 and 23.12).
ALTER TABLE agent_runs ADD COLUMN verdict TEXT NOT NULL DEFAULT '';
