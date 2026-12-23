-- 23.12: a coin's liquidity when it was first seen, kept for good. The history's liquidity filters («ликв ≥ $50k») read
-- the snapshots, but 90 % of new coins get none in their first hour, and for those the history used the coin's
-- liquidity of TODAY: the survivors passed, the dead (≈ $0 now) were filtered out — a look into the future. With this
-- column the history knows the launch liquidity of every coin found from now on; an unknown one is a flat $20k.
ALTER TABLE pulse_tokens ADD COLUMN liq0 REAL;
