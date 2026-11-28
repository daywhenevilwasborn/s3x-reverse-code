-- A demo trade knows which strategy opened it and when its time runs out (28.11: proven strategies trade by themselves).
ALTER TABLE pulse_paper_trades ADD COLUMN strategy TEXT;
ALTER TABLE pulse_paper_trades ADD COLUMN hold_until TEXT;
