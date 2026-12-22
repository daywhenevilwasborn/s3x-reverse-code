-- The window froze on two Pulse statements (22.12, the speedometer). Measured on a copy of the real base, 88 thousand coins:
-- the price refresh's choice of coins 750 ms → 85 ms, the clean-up of forgotten coins 1.6 s → 30 ms.
-- the clean-up asks which coins have candles: an index of those alone, so the candles' data is not read
CREATE INDEX IF NOT EXISTS pulse_candles_had ON pulse_candles (token_id) WHERE candles > 0;
-- the refresh picks its coins in parts (service.ts refreshPrices): each part answered from an index
CREATE INDEX IF NOT EXISTS pulse_tokens_tracked ON pulse_tokens (id) WHERE tracked = 1;
CREATE INDEX IF NOT EXISTS pulse_tokens_seen_vol ON pulse_tokens (first_seen_at, vol_h24);
CREATE INDEX IF NOT EXISTS pulse_tokens_stage_vol ON pulse_tokens (stage, vol_h24);
-- (first_seen_at, vol_h24) serves everything (first_seen_at) did
DROP INDEX IF EXISTS pulse_tokens_seen;
