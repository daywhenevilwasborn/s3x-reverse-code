-- 13.12.2026, the speedometer: five frequent queries read all 45k coins (each row carries its check's JSON) to filter by
-- the coin's age. Measured on a copy of the live base: learning trades 76 → 1 ms, the check queue 240 → 90 ms, the
-- clean-up's pick 101 → 56 ms.
CREATE INDEX IF NOT EXISTS pulse_tokens_born ON pulse_tokens (COALESCE(created_at, first_seen_at));
CREATE INDEX IF NOT EXISTS pulse_tokens_seen ON pulse_tokens (first_seen_at);
