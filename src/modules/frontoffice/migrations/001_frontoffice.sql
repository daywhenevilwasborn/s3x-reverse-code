-- Front office (US local services): what AI assistants recommend in a city, the companies we could help, and the
-- caller's board (a friend in Florida calls; the deal is closed through Useme).

-- one question put to an AI assistant with web search, and what it answered
CREATE TABLE fo_answers (
  id        INTEGER PRIMARY KEY,
  niche     TEXT NOT NULL,
  city      TEXT NOT NULL,
  prompt    TEXT NOT NULL,
  engine    TEXT NOT NULL,
  answer    TEXT NOT NULL DEFAULT '',
  -- JSON: company names in the order the assistant gave them
  names     TEXT NOT NULL DEFAULT '[]',
  -- JSON: [{ title, url }] the pages the assistant cited
  sources   TEXT NOT NULL DEFAULT '[]',
  at        TEXT NOT NULL
);
CREATE INDEX fo_answers_market ON fo_answers (niche, city, at);

-- a local company that could buy an AI front desk / AI visibility
CREATE TABLE fo_prospects (
  id            INTEGER PRIMARY KEY,
  niche         TEXT NOT NULL,
  city          TEXT NOT NULL,
  name          TEXT NOT NULL,
  website       TEXT NOT NULL UNIQUE,
  phone         TEXT NOT NULL DEFAULT '',
  email         TEXT NOT NULL DEFAULT '',
  -- JSON: SiteSignals (h24, booking, chat, answering, schema, faq)
  signals       TEXT NOT NULL DEFAULT '{}',
  ai_asked      INTEGER NOT NULL DEFAULT 0,
  ai_mentioned  INTEGER NOT NULL DEFAULT 0,
  -- JSON: names the assistants recommended instead
  competitors   TEXT NOT NULL DEFAULT '[]',
  need          INTEGER NOT NULL DEFAULT 0,
  pitch         TEXT NOT NULL DEFAULT '',
  gaps_ru       TEXT NOT NULL DEFAULT '',
  -- new, call (to call), callback, interested, demo (demo sent), won, no
  status        TEXT NOT NULL DEFAULT 'new',
  note          TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX fo_prospects_market ON fo_prospects (niche, city, need);
