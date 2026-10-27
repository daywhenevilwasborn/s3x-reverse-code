-- A listing can say how many offers it already has (Useme shows it in the list) and which category it sits in.
ALTER TABLE gigs ADD COLUMN offers INTEGER;
ALTER TABLE gigs ADD COLUMN category TEXT NOT NULL DEFAULT '';
