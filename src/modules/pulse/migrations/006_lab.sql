-- The strategy lab (29.11, Lelouch: «бесконечно обучался агент торговать … поиск по стратегиям»).
-- Every strategy the search ever judged worth keeping: how it did on the older coins (train), on the newer ones it was not
-- chosen on (valid), and live, forward in time, on the learning trades (fwd). The status is the ladder:
-- tried → shadow (learning trades, virtual, unlimited) → admitted (the demo account) → dropped.
CREATE TABLE pulse_lab (
  id TEXT PRIMARY KEY,
  family TEXT NOT NULL,
  name TEXT NOT NULL,
  about TEXT NOT NULL,
  strategy TEXT NOT NULL,
  genome TEXT,
  born_at TEXT NOT NULL,
  gen INTEGER NOT NULL DEFAULT 0,
  parent TEXT,
  status TEXT NOT NULL DEFAULT 'tried',
  status_at TEXT,
  status_why TEXT,
  judged_at TEXT,
  coins INTEGER,
  train_n INTEGER,
  train_mean REAL,
  train_robust REAL,
  train_z REAL,
  valid_n INTEGER,
  valid_mean REAL,
  score REAL,
  fwd_n INTEGER NOT NULL DEFAULT 0,
  fwd_mean REAL,
  fwd_robust REAL,
  fwd_z REAL,
  fwd_sum REAL
);
CREATE INDEX pulse_lab_status ON pulse_lab (status, score);

-- The learning trades: every signal of every strategy in the shadow or admitted, opened at the live price, closed by
-- its own take, stop, trailing stop or time. Virtual and without the account's limits: the market answers every minute.
CREATE TABLE pulse_shadow (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy TEXT NOT NULL,
  token_id INTEGER NOT NULL,
  symbol TEXT NOT NULL DEFAULT '',
  opened_at TEXT NOT NULL,
  entry_price REAL NOT NULL,
  liq_usd REAL,
  tp REAL NOT NULL,
  sl REAL NOT NULL,
  trail REAL,
  trail_arm REAL,
  hold_until TEXT NOT NULL,
  best_mult REAL NOT NULL DEFAULT 1,
  last_mult REAL NOT NULL DEFAULT 1,
  marked_at TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  closed_at TEXT,
  exit_mult REAL,
  exit_reason TEXT,
  pnl_pct REAL,
  UNIQUE (strategy, token_id)
);
CREATE INDEX pulse_shadow_open ON pulse_shadow (status, token_id);
CREATE INDEX pulse_shadow_closed ON pulse_shadow (strategy, status, closed_at);

-- How the search goes, a point every ten minutes: the curve that shows when the winners start to rise.
CREATE TABLE pulse_lab_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  tried INTEGER NOT NULL,
  coins INTEGER NOT NULL,
  shadow INTEGER NOT NULL,
  admitted INTEGER NOT NULL,
  fwd_trades INTEGER NOT NULL,
  best_fwd REAL,
  positive_fwd INTEGER NOT NULL DEFAULT 0
);

-- the demo account follows the strategy's trailing stop too
ALTER TABLE pulse_paper_trades ADD COLUMN trail_pct REAL;
ALTER TABLE pulse_paper_trades ADD COLUMN trail_arm_pct REAL;
