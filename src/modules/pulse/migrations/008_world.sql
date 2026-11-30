-- 30.11.2026: «Мир» — what the world does around the market, as data that can be measured and compared:
--   ship       transits a day through the sea chokepoints (IMF PortWatch; the data comes about a week late)
--   sky        aircraft in the air now, in all and by region (OpenSky, anonymous)
--   bet        prediction markets on crypto and the world (Polymarket): the probability and its move a day
--   attention  what people read yesterday (Wikipedia's most read): the topics a memecoin can be named after
CREATE TABLE pulse_world (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  at TEXT NOT NULL,
  value REAL,
  label TEXT NOT NULL DEFAULT '',
  extra TEXT NOT NULL DEFAULT '',
  UNIQUE (kind, key, at)
);
CREATE INDEX pulse_world_kind ON pulse_world (kind, at);
