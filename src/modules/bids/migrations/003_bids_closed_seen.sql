-- When the closed-order check first saw the order of a waiting Useme offer stop taking offers (ISO time).
-- The offer becomes «отказ» only when a later look, hours apart, sees the same; seen open again, the mark is cleared.
ALTER TABLE bids ADD COLUMN closed_seen_at TEXT;
