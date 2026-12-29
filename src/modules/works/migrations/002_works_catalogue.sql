-- The list becomes the whole catalogue of what is live: portfolio sites, tools, samples made for one order, service
-- pages. `shows` = what the page proves to a client, so a fitting example is found before a new one is built.
ALTER TABLE works ADD COLUMN kind TEXT NOT NULL DEFAULT 'site';
ALTER TABLE works ADD COLUMN shows TEXT NOT NULL DEFAULT '';
