-- 30.11.2026 night: the perpetuals' funding (Binance open data, % per 8 h) for the crypto lab's funding gene.
CREATE TABLE pulse_funding (
  pair TEXT    NOT NULL,
  t    INTEGER NOT NULL,   -- when it was settled, epoch ms
  rate REAL    NOT NULL,   -- % per 8 h
  PRIMARY KEY (pair, t)
) WITHOUT ROWID;
