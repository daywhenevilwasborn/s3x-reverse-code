-- The caller's marks on general US leads (20.11): the caller's desk shows every US lead with a phone, not only the
-- front-office trades. The mark lives here (what the desk shows back), and is written into the lead itself too.
CREATE TABLE fo_lead_calls (
  lead_id  INTEGER PRIMARY KEY,
  -- '' (unmarked), callback, interested, demo, won, no, dnc
  mark     TEXT NOT NULL DEFAULT '',
  note     TEXT NOT NULL DEFAULT '',
  at       TEXT NOT NULL
);
