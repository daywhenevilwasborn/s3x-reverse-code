-- «это был я» (20.11.2026): the owner's own visits stay in the table but leave the counts and the list.
ALTER TABLE portfolio_visits ADD COLUMN mine INTEGER NOT NULL DEFAULT 0 CHECK (mine IN (0, 1));
