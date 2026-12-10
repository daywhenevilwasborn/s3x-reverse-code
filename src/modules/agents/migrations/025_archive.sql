-- 10.12.2026: the archive of S3X://SYSTEM, what the system learns, in layers (archive.ts), and the quests and lessons
-- the headquarters put on the Altar from it (proposal ids of agent_proposals).
CREATE TABLE archive_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  layer TEXT NOT NULL DEFAULT 'raw',
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  benefit TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  sources TEXT NOT NULL DEFAULT '[]',
  source_date TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL DEFAULT '',
  found_by TEXT NOT NULL DEFAULT '',
  task_id INTEGER,
  score INTEGER,
  verdict TEXT NOT NULL DEFAULT '',
  checked_by TEXT NOT NULL DEFAULT '',
  proposal_id INTEGER,
  fingerprint TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT
);
CREATE INDEX archive_items_layer ON archive_items (layer, updated_at);
CREATE TABLE archive_quests (
  proposal_id INTEGER PRIMARY KEY,
  who TEXT NOT NULL DEFAULT 'terminal',
  task_id INTEGER,
  cards TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  done_at TEXT,
  note TEXT NOT NULL DEFAULT ''
);
