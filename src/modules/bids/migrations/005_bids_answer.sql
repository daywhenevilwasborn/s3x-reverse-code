-- What the client answered to an offer and why, in short: a question, a sample asked for, a refusal with its reason.
-- Useme shows the text only in its own site, so the owner (or a terminal, from his words) writes it down here.
ALTER TABLE bids ADD COLUMN answer TEXT NOT NULL DEFAULT '';
ALTER TABLE bids ADD COLUMN answer_why TEXT NOT NULL DEFAULT '';
