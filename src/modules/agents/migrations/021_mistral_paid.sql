-- 30.11.2026: Mistral took the API off its free plan (since ~05.11 every call answers HTTP 402 «You need a subscription
-- to access this API», billing_no_api_budget_configured). Its engines are switched off so the office stops knocking;
-- the agents that preferred them fall back to the next engine by priority. Switched back on by hand once billing is on.
UPDATE agent_engines
SET enabled = 0, last_error = 'Mistral: API только с оплатой (с 05.11.2026) — выключен 30.11, включить после подключения оплаты'
WHERE base_url LIKE 'https://api.mistral.ai%' AND enabled = 1;
UPDATE agents SET prefer_slot = 0 WHERE prefer_slot IN (SELECT slot FROM agent_engines WHERE base_url LIKE 'https://api.mistral.ai%');
