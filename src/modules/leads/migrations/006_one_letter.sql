-- One letter per lead (14.11): a lead we already wrote to and that did not answer was cooled down to «paused» after a
-- week and became open for a new first letter a month later. Such leads go back to «sent» (written, no answer) and stay
-- there; bounced or opted-out ones keep «paused». The count of «sent» leads now matches the letters actually sent.
UPDATE leads
   SET status = 'sent', next_followup_on = NULL, cooldown_until = NULL
 WHERE status IN ('paused', 'new', 'queued')
   AND do_not_contact = 0
   AND COALESCE(email_state, '') NOT IN ('bad', 'blocked')
   AND EXISTS (SELECT 1 FROM outreach_log o WHERE o.lead_id = leads.id AND o.kind = 'initial');
