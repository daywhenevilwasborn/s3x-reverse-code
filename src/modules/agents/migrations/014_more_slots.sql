-- More engine slots: one provider key may serve several models (each its own slot, limits and rests), so 6 is too few.

CREATE TABLE agent_engines_new (
  slot           INTEGER PRIMARY KEY CHECK (slot BETWEEN 1 AND 12),
  name           TEXT    NOT NULL,
  base_url       TEXT    NOT NULL,
  model          TEXT    NOT NULL,
  priority       INTEGER NOT NULL DEFAULT 10,
  enabled        INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  cooldown_until TEXT,
  last_error     TEXT    NOT NULL DEFAULT '',
  ok_count       INTEGER NOT NULL DEFAULT 0,
  fail_count     INTEGER NOT NULL DEFAULT 0,
  req_cap        INTEGER NOT NULL DEFAULT 0,
  token_cap      INTEGER NOT NULL DEFAULT 0,
  day_key        TEXT    NOT NULL DEFAULT '',
  day_req        INTEGER NOT NULL DEFAULT 0,
  day_tokens     INTEGER NOT NULL DEFAULT 0
);
INSERT INTO agent_engines_new (slot, name, base_url, model, priority, enabled, cooldown_until, last_error, ok_count, fail_count, req_cap, token_cap, day_key, day_req, day_tokens)
  SELECT slot, name, base_url, model, priority, enabled, cooldown_until, last_error, ok_count, fail_count, req_cap, token_cap, day_key, day_req, day_tokens FROM agent_engines;
DROP TABLE agent_engines;
ALTER TABLE agent_engines_new RENAME TO agent_engines;
