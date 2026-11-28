-- Pulse: the memecoin market on Solana, watched and written down, so the office can learn to read it (28.11, Lelouch).
-- Research and a paper account only: no wallet, no keys, no real trade ever leaves this app.

-- every token the collector has met, with its latest picture
CREATE TABLE pulse_tokens (
  id             INTEGER PRIMARY KEY,
  mint           TEXT    NOT NULL UNIQUE,
  symbol         TEXT    NOT NULL DEFAULT '',
  name           TEXT    NOT NULL DEFAULT '',
  image          TEXT    NOT NULL DEFAULT '',
  pool           TEXT    NOT NULL DEFAULT '',
  dex            TEXT    NOT NULL DEFAULT '',
  -- new (on the launch curve) · final (near the end of it) · migrated (out on a real pool)
  stage          TEXT    NOT NULL DEFAULT 'new' CHECK (stage IN ('new', 'final', 'migrated')),
  -- where we first saw it: new-pools, trending, boosts, profiles
  found_via      TEXT    NOT NULL DEFAULT '',
  created_at     TEXT,
  first_seen_at  TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL,
  price_usd      REAL,
  mcap_usd       REAL,
  liquidity_usd  REAL,
  vol_m5         REAL,
  vol_h1         REAL,
  vol_h24        REAL,
  chg_m5         REAL,
  chg_h1         REAL,
  chg_h24        REAL,
  buys_h1        INTEGER,
  sells_h1       INTEGER,
  buyers_h1      INTEGER,
  sellers_h1     INTEGER,
  -- DexScreener: the team paid for its profile (a good sign in the Axiom checklist)
  dex_paid       INTEGER NOT NULL DEFAULT 0,
  boosts         INTEGER NOT NULL DEFAULT 0,
  -- the last safety check (rugcheck) as the checklist sees it, JSON; null until checked
  checklist      TEXT,
  -- 0..100 from the checklist, null until checked
  score          INTEGER,
  checked_at     TEXT,
  rugged         INTEGER NOT NULL DEFAULT 0,
  -- keep following this token (price snapshots) — the paper account and the office use it
  tracked        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX pulse_tokens_stage ON pulse_tokens (stage, updated_at);
CREATE INDEX pulse_tokens_check ON pulse_tokens (checked_at);

-- a token's numbers over time: what happened after we saw it (the training data)
CREATE TABLE pulse_snapshots (
  id            INTEGER PRIMARY KEY,
  token_id      INTEGER NOT NULL REFERENCES pulse_tokens (id) ON DELETE CASCADE,
  at            TEXT    NOT NULL,
  price_usd     REAL,
  mcap_usd      REAL,
  liquidity_usd REAL,
  vol_h1        REAL,
  buys_h1       INTEGER,
  sells_h1      INTEGER,
  holders       INTEGER
);
CREATE INDEX pulse_snapshots_token ON pulse_snapshots (token_id, at);

-- crypto news from public feeds
CREATE TABLE pulse_news (
  id         INTEGER PRIMARY KEY,
  source     TEXT NOT NULL,
  ext_id     TEXT NOT NULL,
  title      TEXT NOT NULL,
  url        TEXT NOT NULL,
  summary    TEXT NOT NULL DEFAULT '',
  posted_at  TEXT,
  seen_at    TEXT NOT NULL,
  UNIQUE (source, ext_id)
);
CREATE INDEX pulse_news_seen ON pulse_news (seen_at);

-- the market as a whole: fear & greed, total cap, SOL price
CREATE TABLE pulse_macro (
  id          INTEGER PRIMARY KEY,
  at          TEXT NOT NULL,
  fear_greed  INTEGER,
  fg_label    TEXT NOT NULL DEFAULT '',
  total_cap   REAL,
  cap_chg_24h REAL,
  btc_dom     REAL,
  sol_usd     REAL
);

-- the collector's log: what it read, when, from where (the live strip on the screen)
CREATE TABLE pulse_events (
  id       INTEGER PRIMARY KEY,
  at       TEXT NOT NULL,
  source   TEXT NOT NULL,
  -- token · news · macro · check · error
  kind     TEXT NOT NULL,
  text     TEXT NOT NULL,
  token_id INTEGER REFERENCES pulse_tokens (id) ON DELETE SET NULL
);
CREATE INDEX pulse_events_at ON pulse_events (at);

-- when each source last ran and how it went
CREATE TABLE pulse_sources (
  id         TEXT PRIMARY KEY,
  last_at    TEXT,
  last_ok_at TEXT,
  last_error TEXT,
  items      INTEGER NOT NULL DEFAULT 0
);
