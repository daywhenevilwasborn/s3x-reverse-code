-- 13.12.2026: the first fates came from DexScreener, which drops dead pairs and coins still on the pump.fun curve from
-- its answer — «not there» read as «drained» (262 of the first 300), though their pools still held $1–4k. The fate is
-- now the pool's own reserve on GeckoTerminal; everything asked so far is asked again.
UPDATE pulse_candles SET fate = NULL, fate_liq = NULL, fate_at = NULL WHERE fate_at IS NOT NULL;
