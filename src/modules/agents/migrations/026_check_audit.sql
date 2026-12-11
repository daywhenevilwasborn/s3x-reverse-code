-- 11.12.2026: the remarks of the checks a reviewer released a letter over. Until now release() cleared the remarks, so
-- nobody could count how often a check was wrong: «ЛОЖЬ: сайт не открывается» on letters about a broken image stood for
-- a week. With this the office counts, per check, the letters released over it and the ones taken off with it.
ALTER TABLE agent_outbox ADD COLUMN overridden TEXT NOT NULL DEFAULT '';
