-- Market: what sells on marketplaces (Etsy first), measured again and again, so the office learns where to go in.

-- what we watch: a search phrase with the niche and the kind of product it stands for
CREATE TABLE market_keywords (
  id              INTEGER PRIMARY KEY,
  keyword         TEXT    NOT NULL UNIQUE,
  niche           TEXT    NOT NULL DEFAULT '',
  product         TEXT    NOT NULL DEFAULT '',
  -- who added it: seed (first research), agent, owner
  source          TEXT    NOT NULL DEFAULT 'owner',
  active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  note            TEXT    NOT NULL DEFAULT '',
  created_at      TEXT    NOT NULL,
  last_checked_at TEXT
);

-- one measurement of one phrase
CREATE TABLE market_snapshots (
  id             INTEGER PRIMARY KEY,
  keyword_id     INTEGER NOT NULL REFERENCES market_keywords (id) ON DELETE CASCADE,
  at             TEXT    NOT NULL,
  -- etsy-api, browser (read by hand in a browser)
  via            TEXT    NOT NULL,
  -- how many listings answer the phrase (null when the source does not say)
  results        INTEGER,
  sampled        INTEGER NOT NULL DEFAULT 0,
  median_price   REAL,
  currency       TEXT    NOT NULL DEFAULT '',
  -- sales a year of the leading shops (sales since opening / years open), summed
  shop_sales_yr  INTEGER NOT NULL DEFAULT 0,
  -- leading shops opened this or last year with 100+ sales: a newcomer can win here
  young_winners  INTEGER NOT NULL DEFAULT 0,
  favorites      INTEGER,
  views          INTEGER,
  score          REAL    NOT NULL DEFAULT 0,
  detail         TEXT    NOT NULL DEFAULT '{}'
);
CREATE INDEX market_snapshots_kw ON market_snapshots (keyword_id, at);

-- shops seen among the leaders
CREATE TABLE market_shops (
  name       TEXT    PRIMARY KEY,
  shop_id    INTEGER,
  sales      INTEGER,
  since_year INTEGER,
  listings   INTEGER,
  seen_at    TEXT    NOT NULL
);
