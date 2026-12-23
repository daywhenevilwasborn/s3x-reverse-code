-- 23.12: the market's twin of each crypto strategy (crypto-sim.ts marketTwin): the same side and exits, entering at
-- any hour. Its mean on the newer 30 % and forward is the yardstick: a strategy is let in only above it.
ALTER TABLE pulse_crypto_lab ADD COLUMN oos_twin REAL;
ALTER TABLE pulse_crypto_lab ADD COLUMN fwd_twin REAL;
