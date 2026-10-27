-- Every lead is looked at before it is offered: how strong the reason to write is (see screen.ts).
-- screen_state: pending | strong | weak | nosite | gone | error
ALTER TABLE leads ADD COLUMN screen_state TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE leads ADD COLUMN screen_score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE leads ADD COLUMN screen_checked_at TEXT;
ALTER TABLE leads ADD COLUMN screen_detail TEXT NOT NULL DEFAULT '';
CREATE INDEX leads_screen ON leads (screen_state, screen_score DESC);
