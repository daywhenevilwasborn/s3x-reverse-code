-- Content plan: posts per platform with status, schedule, attached files and a signal number.

CREATE TABLE content_posts (
  id            INTEGER PRIMARY KEY,
  title         TEXT    NOT NULL,
  platform      TEXT    NOT NULL CHECK (platform IN ('telegram', 'discord', 'instagram', 'tiktok', 'site')),
  status        TEXT    NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'draft', 'ready', 'posted')),
  planned_on    TEXT,
  planned_time  TEXT,
  posted_at     TEXT,
  files         TEXT    NOT NULL DEFAULT '[]',
  notes         TEXT    NOT NULL DEFAULT '',
  signal_number INTEGER,
  search_text   TEXT    NOT NULL DEFAULT '',
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL
);
CREATE INDEX content_posts_planned ON content_posts (planned_on, status);
