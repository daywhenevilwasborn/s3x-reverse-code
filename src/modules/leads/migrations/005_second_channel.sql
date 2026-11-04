-- An automatic reply to our letter: nobody read it, the lead stays open. When the auto-reply (or the lead's notes)
-- names another channel we can write to, it is kept here and offered on «Сегодня» as a second channel.
-- alt_channel: '' | facebook | instagram | email
ALTER TABLE leads ADD COLUMN auto_reply_at TEXT;
ALTER TABLE leads ADD COLUMN alt_channel TEXT NOT NULL DEFAULT '';
ALTER TABLE leads ADD COLUMN alt_contact TEXT NOT NULL DEFAULT '';
ALTER TABLE leads ADD COLUMN alt_sent_at TEXT;
CREATE INDEX leads_second_channel ON leads (alt_channel, alt_sent_at);
