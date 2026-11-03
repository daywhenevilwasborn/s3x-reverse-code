-- Money: subscriptions and other costs, extra income, and exchange rates (NBP) to see everything in dollars.

CREATE TABLE money_items (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  kind             TEXT    NOT NULL CHECK (kind IN ('expense', 'income')),
  name             TEXT    NOT NULL,
  amount_cents     INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency         TEXT    NOT NULL DEFAULT 'USD',
  period           TEXT    NOT NULL CHECK (period IN ('month', 'year', 'once')),
  -- the first charge; the next ones follow every period
  start_on         TEXT    NOT NULL,
  -- from this day on the price is after_cents (an intro price ends)
  price_change_on  TEXT,
  after_cents      INTEGER,
  -- the last day it is paid (cancelled); NULL = runs on
  end_on           TEXT,
  category         TEXT    NOT NULL DEFAULT 'other',
  notes            TEXT    NOT NULL DEFAULT '',
  created_at       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL
);

CREATE TABLE money_rates (
  currency   TEXT PRIMARY KEY,
  -- units of the currency for one US dollar
  per_usd    REAL NOT NULL,
  on_date    TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
