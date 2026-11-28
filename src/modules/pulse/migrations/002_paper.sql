-- The paper account (28.11, Lelouch: «натренироваться на демо валюте»): virtual SOL, every fill priced by a real
-- Jupiter quote against real liquidity, with fees, so the paper numbers do not flatter us. No wallet behind it.

CREATE TABLE pulse_paper_account (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  start_sol      REAL    NOT NULL,
  cash_sol       REAL    NOT NULL,
  -- platform fee per side, % (Axiom-like terminals take about 1%)
  fee_pct        REAL    NOT NULL DEFAULT 1,
  -- network priority fee per transaction, SOL
  priority_sol   REAL    NOT NULL DEFAULT 0.0005,
  -- the fill comes out this much worse than the quote (memecoins move between the quote and the block), %
  haircut_pct    REAL    NOT NULL DEFAULT 1.5,
  created_at     TEXT    NOT NULL,
  reset_count    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE pulse_paper_trades (
  id              INTEGER PRIMARY KEY,
  token_id        INTEGER REFERENCES pulse_tokens (id) ON DELETE SET NULL,
  mint            TEXT    NOT NULL,
  symbol          TEXT    NOT NULL DEFAULT '',
  stage           TEXT    NOT NULL DEFAULT '',
  -- who opened it: owner, or agent:<name> once the office trades on paper
  opened_by       TEXT    NOT NULL DEFAULT 'owner',
  -- why: required — the journal is what the office learns from
  reason          TEXT    NOT NULL,
  -- the checklist and score at the moment of entry (JSON), and the market around it
  rules_at_entry  TEXT,
  score_at_entry  INTEGER,
  mcap_at_entry   REAL,
  fear_greed      INTEGER,
  opened_at       TEXT    NOT NULL,
  -- SOL paid in total (size + fee + priority) and the token amount received (raw units, as text: it outgrows a double)
  cost_sol        REAL    NOT NULL,
  size_sol        REAL    NOT NULL,
  tokens_raw      TEXT    NOT NULL,
  impact_pct      REAL,
  take_profit_pct REAL,
  stop_loss_pct   REAL,
  status          TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  -- the latest mark: what selling everything now would bring, after fees
  value_sol       REAL,
  marked_at       TEXT,
  best_pct        REAL,
  worst_pct       REAL,
  -- sell quotes that found no route in a row (a rug or a dead pool)
  no_route        INTEGER NOT NULL DEFAULT 0,
  closed_at       TEXT,
  exit_sol        REAL,
  exit_reason     TEXT,
  pnl_sol         REAL,
  pnl_pct         REAL
);
CREATE INDEX pulse_paper_trades_status ON pulse_paper_trades (status, opened_at);
