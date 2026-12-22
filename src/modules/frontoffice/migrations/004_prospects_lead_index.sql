-- The caller's desk asks, for every US lead, whether it is already a front-office company: without this index each
-- lead scanned the whole table (22.12: 320 ms of a frozen window on 4.5 thousand leads, 55 ms with it).
CREATE INDEX IF NOT EXISTS fo_prospects_lead ON fo_prospects (lead_id);
