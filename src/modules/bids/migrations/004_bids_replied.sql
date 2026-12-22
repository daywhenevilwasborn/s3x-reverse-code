-- The day the client wrote back on an offer (a question, a talk), before or without choosing us: the earliest sign an
-- offer worked (the outcomes review counts it). Marked by hand in Оферты, or by the terminal.
ALTER TABLE bids ADD COLUMN replied_on TEXT;
