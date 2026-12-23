-- Three Pulse statements of every minute held REVERSE 0.4–0.8 s at a time (23.12, the speedometer). Measured on a copy
-- of the real base, 80 thousand coins, 18 thousand of them waiting for their first check:
-- the next coins to check 110 ms → 0.1 ms: each kind of due coin read from its own index in the order it is taken
CREATE INDEX IF NOT EXISTS pulse_tokens_unchecked ON pulse_tokens (tracked, COALESCE(vol_h1, 0)) WHERE checked_at IS NULL AND rugged = 0;
CREATE INDEX IF NOT EXISTS pulse_tokens_checked_live ON pulse_tokens (tracked, COALESCE(vol_h1, 0)) WHERE checked_at IS NOT NULL AND rugged = 0;
