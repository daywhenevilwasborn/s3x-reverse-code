-- 05.12.2026 (six TikToks of Lelouch on memecoins): «половина на +X%» — sell half once the price is X% up, the stop of
-- the rest moves to the entry. The learning trades and the demo account keep the rule and what the half brought.
ALTER TABLE pulse_shadow ADD COLUMN half REAL;
-- the multiple of the entry price the half was sold at (null: not yet)
ALTER TABLE pulse_shadow ADD COLUMN half_mult REAL;
ALTER TABLE pulse_paper_trades ADD COLUMN half_pct REAL;
-- the SOL the half brought (already back on the account; null: not yet)
ALTER TABLE pulse_paper_trades ADD COLUMN half_sol REAL;
