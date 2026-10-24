-- Offers sent on freelance platforms (Useme, Fiverr, Upwork …): what was offered, for how much, and whether the client answered.

CREATE TABLE bids (
  id          INTEGER PRIMARY KEY,
  platform    TEXT    NOT NULL DEFAULT 'useme' CHECK (platform IN ('useme', 'fiverr', 'upwork', 'freelancer', 'pph', 'other')),
  title       TEXT    NOT NULL,
  client      TEXT    NOT NULL DEFAULT '',
  url         TEXT    NOT NULL DEFAULT '',
  price       REAL    NOT NULL DEFAULT 0,
  currency    TEXT    NOT NULL DEFAULT 'PLN' CHECK (currency IN ('PLN', 'USD', 'EUR')),
  days        INTEGER,
  sent_on     TEXT    NOT NULL,
  -- sent: waiting for the client · chosen: the client picked us, work starts after payment is confirmed · won: done and paid · lost · withdrawn
  status      TEXT    NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'chosen', 'won', 'lost', 'withdrawn')),
  followup_on TEXT,
  notes       TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL
);
CREATE INDEX bids_status ON bids (status, sent_on);
