-- 13.12.2026 (Lelouch: «делаем всё»): the history did not know which pools were drained. Candles simply end when the
-- liquidity is pulled (pulling it is no trade), so the backtest sold such coins at their last price, while forward a third
-- of the learning trades and 27 of 63 demo trades ended in «no route», −100 %. Each coin of the history now gets its fate:
-- its pool asked again a day after the launch. 'alive', 'pulled' (liquidity under $500 or 5 % of the most it had) or
-- 'gone' (the pool is not there any more); NULL = not asked yet.
ALTER TABLE pulse_candles ADD COLUMN fate TEXT;
ALTER TABLE pulse_candles ADD COLUMN fate_liq REAL;
ALTER TABLE pulse_candles ADD COLUMN fate_at TEXT;
CREATE INDEX IF NOT EXISTS idx_pulse_candles_fate ON pulse_candles (fate_at);
