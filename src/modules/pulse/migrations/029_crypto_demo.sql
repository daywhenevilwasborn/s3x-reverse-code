-- 23.12: the crypto demo account. The admitted crypto strategies trade USDT-margined perpetuals on paper, long and
-- short: a position opens at the exchange's price of the moment (ref) with a slippage (entry), its levels are watched
-- on minute candles (marked_at), it pays the taker fee both ways (fee_usd) and the funding every 8 hours (funding_usd,
-- counted up to funded_to). One position per pair across the account; `name` keeps the strategy's name for the journal.
CREATE TABLE pulse_crypto_paper (
  id          INTEGER PRIMARY KEY,
  strategy    TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  pair        TEXT    NOT NULL,
  side        TEXT    NOT NULL CHECK (side IN ('long', 'short')),
  hour_t      INTEGER NOT NULL,
  opened_at   INTEGER NOT NULL,
  entry       REAL    NOT NULL,
  ref         REAL    NOT NULL,
  qty         REAL    NOT NULL,
  size_usd    REAL    NOT NULL,
  stop0       REAL    NOT NULL,
  target      REAL,
  trail       REAL    NOT NULL DEFAULT 0,
  peak        REAL    NOT NULL,
  hold_until  INTEGER NOT NULL,
  marked_at   INTEGER NOT NULL,
  last        REAL    NOT NULL,
  funded_to   INTEGER NOT NULL,
  funding_usd REAL    NOT NULL DEFAULT 0,
  fee_usd     REAL    NOT NULL DEFAULT 0,
  status      TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at   INTEGER,
  exit        REAL,
  reason      TEXT,
  pnl_usd     REAL,
  pnl_pct     REAL,
  UNIQUE (strategy, pair, hour_t)
);
CREATE INDEX pulse_crypto_paper_status ON pulse_crypto_paper (status, closed_at);
