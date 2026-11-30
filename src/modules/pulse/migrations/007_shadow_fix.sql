-- 29.11: learning trades that ended with no trusted price were counted at zero (−100%) while the coin still traded.
-- Their true exit is unknown (the last price was overwritten), so they leave the count instead of being guessed.
UPDATE pulse_shadow
SET status = 'void', exit_reason = 'цена не прочиталась — не считается'
WHERE status = 'closed' AND exit_reason = 'торги затихли' AND exit_mult = 0;
