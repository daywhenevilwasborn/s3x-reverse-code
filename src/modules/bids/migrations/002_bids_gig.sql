-- The order on the board that an offer answers (null: an offer written by hand, or an order that is gone from the board).
ALTER TABLE bids ADD COLUMN gig_id INTEGER;
CREATE INDEX idx_bids_gig ON bids (gig_id);
