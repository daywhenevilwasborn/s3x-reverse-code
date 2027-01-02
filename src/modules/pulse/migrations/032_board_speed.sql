-- 02.01.2027: with 104 thousand coins each look at the board sorted whole stages (new 370 ms, migrated 230 ms), and the
-- window stood still for that time. The columns are read straight from these, already in order.
CREATE INDEX IF NOT EXISTS pulse_tokens_young ON pulse_tokens (stage, COALESCE(created_at, first_seen_at)) WHERE rugged = 0;
CREATE INDEX IF NOT EXISTS pulse_tokens_loud ON pulse_tokens (stage, COALESCE(vol_h1, 0)) WHERE rugged = 0;
