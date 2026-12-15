-- 15.12.2026: the pain ladder (mechanic «Сигнал боли», agents/cardinal/pain.ts). One row per trouble episode: a
-- background job broken from `since` until it works again. The ladder: the job retries by itself → the system looks
-- for the fix (a question to the system) → the headquarters sees it in its quests → the owner gets one card.
-- Every step is a reversible system change in decision_journal; an undone step is not taken again in the same episode.
CREATE TABLE pain_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job TEXT NOT NULL,
  label TEXT NOT NULL,
  heavy INTEGER NOT NULL DEFAULT 0,
  since TEXT NOT NULL,
  question_id INTEGER,
  asked_at TEXT,
  ask_undone INTEGER NOT NULL DEFAULT 0,
  owner_at TEXT,
  owner_undone INTEGER NOT NULL DEFAULT 0,
  resolved_at TEXT,
  UNIQUE (job, since)
);
CREATE INDEX pain_signals_open ON pain_signals (resolved_at);
