-- 05.12.2026 (werksiz, «мемкоин стратегия ч.2»: look at the developer's stats). The wallet that launched each coin, from
-- the RugCheck report; the developer's past is counted from Pulse's own base ('' = the checker did not say).
ALTER TABLE pulse_tokens ADD COLUMN creator TEXT;
CREATE INDEX IF NOT EXISTS idx_pulse_tokens_creator ON pulse_tokens (creator);
