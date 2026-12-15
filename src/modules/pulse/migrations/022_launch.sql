-- 15.12.2026: a coin's launch read once from the chain (pulse/launch.ts): the bundlers' and snipers' shares of the
-- supply as JSON, or 'none' when its start was out of reach (never walked again). NULL = not read yet.
ALTER TABLE pulse_tokens ADD COLUMN launch TEXT;
