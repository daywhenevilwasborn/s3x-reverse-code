-- (city, niche) pairs the finder searched by itself to keep the US letter queue fed: never the same pair twice
CREATE TABLE finder_auto (
  cell  TEXT PRIMARY KEY,
  at    TEXT NOT NULL
);
