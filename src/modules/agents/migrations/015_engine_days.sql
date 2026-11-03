-- Engine use by day (requests and tokens), kept for the month: the money screen shows how close each free plan is to its limit.

CREATE TABLE agent_engine_days (
  day    TEXT    NOT NULL,
  slot   INTEGER NOT NULL,
  req    INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, slot)
);
