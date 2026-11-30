-- 30.11.2026 evening (Lelouch: «чтобы учились торговать не только на мемкоинах, а просто на крипте тоже»): the big
-- coins on hourly candles (Binance's open market data), a lab that searches strategies on two years of them, and the
-- learning trades each candidate makes forward. Nothing here touches the memecoin lab or its traders.

CREATE TABLE pulse_bars (
  pair TEXT    NOT NULL,
  t    INTEGER NOT NULL,   -- the hour's open, epoch ms (UTC)
  o    REAL    NOT NULL,
  h    REAL    NOT NULL,
  l    REAL    NOT NULL,
  c    REAL    NOT NULL,
  v    REAL    NOT NULL,   -- volume in the quote coin (USDT)
  PRIMARY KEY (pair, t)
) WITHOUT ROWID;

CREATE TABLE pulse_crypto_lab (
  id         TEXT PRIMARY KEY,
  name       TEXT    NOT NULL,
  genome     TEXT    NOT NULL,
  status     TEXT    NOT NULL DEFAULT 'tried' CHECK (status IN ('tried', 'shadow', 'admitted', 'dropped')),
  is_n       INTEGER,
  is_mean    REAL,
  is_z       REAL,
  oos_n      INTEGER,
  oos_mean   REAL,
  oos_z      REAL,
  score      REAL,
  fwd_n      INTEGER NOT NULL DEFAULT 0,
  fwd_mean   REAL,
  fwd_z      REAL,
  fwd_sum    REAL,
  shadow_at  INTEGER,      -- epoch ms: from here on its trades are learning trades (the rules were fixed before)
  created_at TEXT    NOT NULL,
  judged_at  TEXT,
  why        TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX pulse_crypto_lab_status ON pulse_crypto_lab (status, score);

CREATE TABLE pulse_crypto_trades (
  strategy TEXT    NOT NULL,
  pair     TEXT    NOT NULL,
  side     TEXT    NOT NULL,
  entry_t  INTEGER NOT NULL,
  entry    REAL    NOT NULL,
  exit_t   INTEGER,
  exit     REAL,
  ret      REAL,           -- % after costs; null while open
  reason   TEXT,
  PRIMARY KEY (strategy, pair, entry_t)
) WITHOUT ROWID;
