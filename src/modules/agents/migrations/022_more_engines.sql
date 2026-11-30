-- 30.11.2026, evening (Lelouch: «найди ещё модели бесплатные, которые реально можно подключить»): 12 engine slots were
-- all taken (four by the switched-off Mistral), so there was no room for more free providers. Up to 24 now.
-- And one more free engine on the key already there: Gemini's free plan counts each model on its own, so
-- gemini-3.5-flash-lite (free, big context, fast) is a second Gemini engine with its own daily limit. It borrows the key
-- of the Gemini slot (same host, keypool.resolveKey). It stands before Gemini Flash, which often timed out, and takes
-- the long briefs the free Groq plan refuses (8K tokens a minute, HTTP 413).

CREATE TABLE agent_engines_new (
  slot           INTEGER PRIMARY KEY CHECK (slot BETWEEN 1 AND 24),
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

INSERT INTO agent_engines (slot, name, base_url, model, priority, enabled, req_cap, token_cap)
SELECT 13, 'Gemini · Lite (длинные брифы)', base_url, 'gemini-3.5-flash-lite', 19, 1, 400, 0
FROM agent_engines
WHERE base_url LIKE 'https://generativelanguage.googleapis.com%'
  AND NOT EXISTS (SELECT 1 FROM agent_engines WHERE slot = 13)
  AND NOT EXISTS (SELECT 1 FROM agent_engines WHERE model = 'gemini-3.5-flash-lite')
ORDER BY slot
LIMIT 1;
