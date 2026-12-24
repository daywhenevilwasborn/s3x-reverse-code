-- What became of a knowledge card: 'taken' (it changed REVERSE: which commit or file), 'dropped' (looked at against the
-- code and not needed: why), '' = nobody has answered it yet. Until 23.12 a card counted as progress by being found;
-- the map now counts the cards that got an answer (cardinal/cardinal-map.ts, «Разведка»).
ALTER TABLE archive_items ADD COLUMN settled TEXT NOT NULL DEFAULT '';
ALTER TABLE archive_items ADD COLUMN settled_note TEXT NOT NULL DEFAULT '';
ALTER TABLE archive_items ADD COLUMN settled_at TEXT;
