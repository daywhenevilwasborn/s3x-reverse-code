-- Altar: finished work of the agents (products, videos, clips, posts) waiting for the owner's yes before it goes out.
-- One table for every pipeline and niche, so the money panel can later say which niche earns.

CREATE TABLE altar_items (
  id           INTEGER PRIMARY KEY,
  kind         TEXT    NOT NULL CHECK (kind IN ('product', 'video', 'clip', 'post', 'design', 'other')),
  -- where it goes out: gumroad, etsy, tiktok, whop … (free text, lower case)
  pipeline     TEXT    NOT NULL DEFAULT '',
  niche        TEXT    NOT NULL DEFAULT '',
  title        TEXT    NOT NULL,
  -- the listing text, caption or description (markdown)
  body         TEXT    NOT NULL DEFAULT '',
  -- JSON array of local file paths (the product file, the video, the cover)
  files        TEXT    NOT NULL DEFAULT '[]',
  price_cents  INTEGER,
  currency     TEXT    NOT NULL DEFAULT '',
  agent_id     INTEGER,
  task_id      INTEGER,
  -- hash of what the owner sees; the same work is not put on the altar twice
  fingerprint  TEXT    NOT NULL UNIQUE,
  -- the fingerprint at the moment of the yes: work changed after it needs a new yes
  approved_fp  TEXT,
  status       TEXT    NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'rejected', 'redo', 'published')),
  note         TEXT    NOT NULL DEFAULT '',
  url          TEXT    NOT NULL DEFAULT '',
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL,
  decided_at   TEXT,
  published_at TEXT
);
CREATE INDEX altar_items_status ON altar_items (status, id);
CREATE INDEX altar_items_niche ON altar_items (niche, status);
