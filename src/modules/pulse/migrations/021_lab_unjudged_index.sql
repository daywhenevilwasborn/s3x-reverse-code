-- 13.12.2026, the speedometer: the look for unjudged strategies read the whole lab (every row carries its genome JSON)
-- once a minute. A partial index holds only the unjudged ones: the look reads nothing when there are none.
CREATE INDEX IF NOT EXISTS pulse_lab_unjudged ON pulse_lab (id) WHERE judged_at IS NULL;
