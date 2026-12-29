-- 29.12: the depth map («Карта»). Once a minute the order book of a few pairs (BTC, ETH, SOL, the pairs of open demo
-- trades, the pair last looked at) folded into price steps: what stands where, ±1.5 % around the price. The steps are
-- kept 48 hours (the rewind); the price and the lean of the book 30 days: they answer whether the lean foretells anything.
CREATE TABLE pulse_depth (
  pair TEXT    NOT NULL,
  at   INTEGER NOT NULL,   -- epoch ms
  mid  REAL    NOT NULL,
  step REAL    NOT NULL,   -- the height of one step, in price
  lo   REAL    NOT NULL,   -- the lower edge of the first step
  bins TEXT,               -- JSON: $ standing in each step; NULL once older than 48 hours
  lean REAL    NOT NULL,   -- (bids − asks) / (bids + asks) within 1 % of the price: −1…1
  PRIMARY KEY (pair, at)
) WITHOUT ROWID;
CREATE INDEX pulse_depth_at ON pulse_depth (at);
-- the minute's sweep looks only at the records that still have their steps
CREATE INDEX pulse_depth_bins ON pulse_depth (at) WHERE bins IS NOT NULL;
