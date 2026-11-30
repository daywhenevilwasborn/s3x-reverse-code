-- 30.11.2026 night: the crypto lab judges a strategy's strength by days (the 24 coins move together with BTC, so the
-- trades of one day are one piece of evidence, not 24), adds the squeeze and the pullback, stops by ATR and crosses
-- good strategies. The tried ones were judged by trades: forgotten, so every one is judged the same way.
DELETE FROM pulse_crypto_lab WHERE status = 'tried';
