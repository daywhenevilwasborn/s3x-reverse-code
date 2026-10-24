-- Is the address behind an e-mail lead worth sending to, and may we write to this lead at all.
-- email_state: unknown (never checked) | ok | risky (a server asked us to retry later) | blocked (the server refused us, the address may be fine) | bad (no such mailbox / bounce).
ALTER TABLE leads ADD COLUMN email_state TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE leads ADD COLUMN email_checked_at TEXT;
ALTER TABLE leads ADD COLUMN email_detail TEXT NOT NULL DEFAULT '';
-- "no" from the lead, or an address that bounced for good: the lead is never offered, enqueued or marked sent again.
ALTER TABLE leads ADD COLUMN do_not_contact INTEGER NOT NULL DEFAULT 0;

-- Addresses that must never be written to again. Survives deleting the lead and re-importing the same sheet.
CREATE TABLE suppressions (
  email    TEXT PRIMARY KEY,
  reason   TEXT NOT NULL,
  added_on TEXT NOT NULL
);
