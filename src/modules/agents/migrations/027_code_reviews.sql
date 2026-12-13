-- 12.12.2026 (plan 04 §3.1, «автор — проверяющий — вердикт»): every commit of REVERSE gets a second look by the Eye,
-- automatically. Llivel writes the code and so far judged it herself; now an independent reviewer says ok or what is
-- wrong, and the office counts how often it finds something. The commits there were before this went in as 'baseline'.
CREATE TABLE IF NOT EXISTS code_reviews (
  sha TEXT PRIMARY KEY,
  subject TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  committed_at TEXT NOT NULL DEFAULT '',
  -- baseline | new | ok | issues | unclear | skipped
  status TEXT NOT NULL DEFAULT 'new',
  findings TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  reviewer TEXT NOT NULL DEFAULT '',
  task_id INTEGER,
  -- review tasks given for this commit: after three that did not finish it is left as 'unclear'
  tries INTEGER NOT NULL DEFAULT 0,
  seen_at TEXT NOT NULL,
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS code_reviews_status ON code_reviews (status, committed_at);
