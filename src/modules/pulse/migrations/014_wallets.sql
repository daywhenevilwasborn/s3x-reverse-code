-- 30.11.2026 night (Lelouch: «можешь реально построить копирование чужих кошельков?» — «строй»): wallets watched on
-- Solana, their swaps, and the learning copies — what a copy would really get, entering a few seconds after them.
-- Demo only: no keys, no real orders.

CREATE TABLE pulse_wallets (
  address    TEXT PRIMARY KEY,
  label      TEXT    NOT NULL DEFAULT '',
  source     TEXT    NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'found')),
  status     TEXT    NOT NULL DEFAULT 'watch' CHECK (status IN ('watch', 'copy', 'paused')),
  added_at   TEXT    NOT NULL,
  last_sig   TEXT,
  synced_at  TEXT,
  why        TEXT    NOT NULL DEFAULT '',
  card       TEXT    NOT NULL DEFAULT '{}'
);

CREATE TABLE pulse_wallet_swaps (
  sig       TEXT    NOT NULL,
  wallet    TEXT    NOT NULL,
  mint      TEXT    NOT NULL,
  side      TEXT    NOT NULL CHECK (side IN ('buy', 'sell')),
  sol       REAL    NOT NULL,
  tokens    REAL    NOT NULL,
  price     REAL    NOT NULL,   -- SOL per token
  fee_sol   REAL    NOT NULL DEFAULT 0,
  at        INTEGER NOT NULL,   -- epoch ms of the block
  PRIMARY KEY (sig, wallet)
);
CREATE INDEX pulse_wallet_swaps_w ON pulse_wallet_swaps (wallet, at);

CREATE TABLE pulse_wallet_copies (
  id           INTEGER PRIMARY KEY,
  wallet       TEXT    NOT NULL,
  mint         TEXT    NOT NULL,
  target_sig   TEXT    NOT NULL UNIQUE,
  target_price REAL    NOT NULL,
  opened_at    INTEGER NOT NULL,
  entry        REAL    NOT NULL,   -- the copy's price, a few seconds after the target
  gap_pct      REAL    NOT NULL,   -- how much dearer than the target, %
  size_sol     REAL    NOT NULL,
  closed_at    INTEGER,
  exit         REAL,
  ret_pct      REAL,
  status       TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  reason       TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX pulse_wallet_copies_w ON pulse_wallet_copies (wallet, status);
