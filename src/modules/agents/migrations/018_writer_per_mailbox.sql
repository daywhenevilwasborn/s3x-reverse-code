-- One writer per mailbox (05.11): every letter belongs to the mailbox its writer wrote it for, from the draft on.
-- Letters written before this belong to the region's first mailbox (they were written by its writer).
UPDATE agent_outbox SET mailbox = region WHERE mailbox IS NULL;
