-- 17.12.2026: the Repairer (mechanic «Ремонтник», agents/cardinal/repair.ts). A trouble of the pain ladder that the system
-- could not fix by itself goes to the Eye, run without a window: it fixes REVERSE's code in its own copy (a git worktree),
-- the checks run, a second look (the reviewer) judges the change, and a passed repair is installed at night. Every repair
-- stays here for the Eye or Llivel in the terminal to judge again; a bad one is taken back and becomes a lesson.
CREATE TABLE repairs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pain_id INTEGER,
  job TEXT NOT NULL,
  label TEXT NOT NULL,
  error TEXT NOT NULL DEFAULT '',
  -- queued → fixing → checking → reviewing → ready → installing → installed; or nofix / failed / rejected / reverted
  status TEXT NOT NULL DEFAULT 'queued',
  branch TEXT,
  base_sha TEXT,
  commit_sha TEXT,
  cause TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  files TEXT NOT NULL DEFAULT '',
  checks TEXT NOT NULL DEFAULT '',
  review_verdict TEXT,
  review_note TEXT NOT NULL DEFAULT '',
  -- the terminal's own look (the Eye or Llivel, whoever came first): ok / bad
  eye_verdict TEXT,
  eye_by TEXT,
  eye_note TEXT NOT NULL DEFAULT '',
  eye_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  installed_at TEXT
);
CREATE INDEX repairs_status ON repairs (status);

-- what a bad repair taught: the next repairs read the newest lessons before they start
CREATE TABLE repair_lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repair_id INTEGER,
  lesson TEXT NOT NULL,
  by TEXT NOT NULL,
  at TEXT NOT NULL
);
