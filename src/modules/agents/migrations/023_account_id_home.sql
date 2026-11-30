-- 30.11.2026 night: the Cloudflare account id went into the «Адрес» of another card (Gemini · Lite), so Gemini lost
-- its address and Cloudflare still had the placeholder. The id (a bare 32-hex string) is moved to where the
-- placeholder is, Gemini gets its address back, and both are marked to check themselves after the start.
UPDATE agent_engines
SET base_url = replace(base_url, 'ID_АККАУНТА', (SELECT base_url FROM agent_engines WHERE length(base_url) = 32 AND base_url NOT GLOB '*[^0-9a-f]*' LIMIT 1)),
    last_error = 'проверка: адрес исправлен, проверяю', cooldown_until = NULL
WHERE base_url LIKE '%ID_АККАУНТА%'
  AND EXISTS (SELECT 1 FROM agent_engines WHERE length(base_url) = 32 AND base_url NOT GLOB '*[^0-9a-f]*');
UPDATE agent_engines
SET base_url = 'https://generativelanguage.googleapis.com/v1beta/openai', last_error = '', cooldown_until = NULL
WHERE length(base_url) = 32 AND base_url NOT GLOB '*[^0-9a-f]*' AND model LIKE 'gemini%';
