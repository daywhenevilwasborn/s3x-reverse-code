-- 23.12: the forward test on every new coin. The learning trades catch only the coins REVERSE watched live at the
-- minute of a signal (573 trades on 161 coins in a week, of 17 800 launches); the simulator agrees with them on the
-- same coin, so a strategy is judged forward on all the coins launched after it entered the shadow (fwd_from).
-- pulse_lab_fwd holds those simulated trades, net of the same costs; fwd_sim says how many of fwd_n came from there.
ALTER TABLE pulse_lab ADD COLUMN fwd_from TEXT;
ALTER TABLE pulse_lab ADD COLUMN fwd_sim INTEGER NOT NULL DEFAULT 0;
UPDATE pulse_lab SET fwd_from = status_at WHERE status IN ('shadow', 'admitted');

CREATE TABLE pulse_lab_fwd (
  strategy TEXT    NOT NULL,
  token_id INTEGER NOT NULL,
  pct      REAL    NOT NULL,
  reason   TEXT,
  PRIMARY KEY (strategy, token_id)
) WITHOUT ROWID;
