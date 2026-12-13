-- 13.12.2026 (Lelouch: «давай проверим», Bubblemaps for free): who funded the coin's biggest holders. A scam spreads
-- its supply over fresh wallets funded from one place, so «top 10 under 10 %» looks safe while one hand holds it; RugCheck's
-- own «linked» is 0 on 769 of 855 fresh coins. Measured once per coin, minutes after the launch, through Helius.
CREATE TABLE IF NOT EXISTS pulse_clusters (
  token_id     INTEGER PRIMARY KEY REFERENCES pulse_tokens (id) ON DELETE CASCADE,
  at           TEXT    NOT NULL,
  -- the coin's age at the measure, minutes
  age_min      REAL,
  -- wallets among the biggest holders (pools and programs left out), and how many had a funder found
  wallets      INTEGER NOT NULL,
  funded       INTEGER NOT NULL,
  -- shares of the supply, %: held by wallets that share a funder with another top holder; by wallets born under a day
  -- before; by the biggest group of one funder; by all the wallets measured
  linked_share REAL,
  fresh_share  REAL,
  max_cluster  REAL,
  top_share    REAL,
  -- [{ owner, share, funder, first }] for the later look (a funder behind many coins is an exchange, not a hand)
  holders      TEXT    NOT NULL DEFAULT '[]',
  error        TEXT
);
