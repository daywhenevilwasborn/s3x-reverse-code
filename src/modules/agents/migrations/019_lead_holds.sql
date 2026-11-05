-- Writers of one country work at the same time (05.11): a writer reserves a lead the moment it takes it, so two writers
-- never write to the same business. A hold lasts a few hours; the letter in the outbox then keeps the lead taken.
CREATE TABLE agent_lead_holds (
  lead_id INTEGER PRIMARY KEY,
  mailbox TEXT NOT NULL,
  until   TEXT NOT NULL
);
