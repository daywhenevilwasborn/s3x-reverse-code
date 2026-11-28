-- History to learn from fast (28.11, Lelouch: «можем ускорить обучение… собрать истории… глобальный анализ»).
-- Instead of waiting for a few paper trades a day, every coin that traded becomes a test case: its price story is
-- kept, and whole strategies are replayed on all of it at once, with the fees and the risk rules of the paper account.

-- every safety check, not only the latest: a replay must judge a coin by what was known at the moment of entry
CREATE TABLE pulse_checks (
  id         INTEGER PRIMARY KEY,
  token_id   INTEGER NOT NULL REFERENCES pulse_tokens (id) ON DELETE CASCADE,
  at         TEXT    NOT NULL,
  score      INTEGER,
  checklist  TEXT    NOT NULL,
  rugged     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX pulse_checks_token ON pulse_checks (token_id, at);
INSERT INTO pulse_checks (token_id, at, score, checklist, rugged)
  SELECT id, checked_at, score, checklist, rugged FROM pulse_tokens WHERE checklist IS NOT NULL AND checked_at IS NOT NULL;

-- a coin's price story: 5-minute candles of its first day (GeckoTerminal OHLCV), one row per coin, fetched at 2
-- and 24 hours of age; prices relative to the first open, to keep the row small
CREATE TABLE pulse_candles (
  token_id    INTEGER PRIMARY KEY REFERENCES pulse_tokens (id) ON DELETE CASCADE,
  fetched_at  TEXT    NOT NULL,
  -- the coin's birth (pool creation) and how many hours of its life the candles cover
  born_at     TEXT    NOT NULL,
  covers_h    REAL    NOT NULL,
  step_min    INTEGER NOT NULL DEFAULT 5,
  -- price of the first open, USD; candles are [minutes after born, open, high, low, close, volume USD] / p0
  p0          REAL,
  -- tokens in circulation (market cap / price), to know the cap at any candle
  supply      REAL,
  data        TEXT    NOT NULL DEFAULT '[]',
  candles     INTEGER NOT NULL DEFAULT 0,
  -- the story in a few numbers, for the global analysis
  max_mult    REAL,
  min_mult    REAL,
  last_mult   REAL,
  peak_min    INTEGER
);
CREATE INDEX pulse_candles_fetched ON pulse_candles (fetched_at);

-- every replay of the strategies over the history, kept to see how the verdicts move as the data grows
CREATE TABLE pulse_backtests (
  id      INTEGER PRIMARY KEY,
  at      TEXT    NOT NULL,
  tokens  INTEGER NOT NULL,
  report  TEXT    NOT NULL
);
