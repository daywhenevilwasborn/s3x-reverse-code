-- Orders found in public feeds of freelance / remote-job boards. Only a title, a link and a short
-- summary are kept: the listing itself is read on its own site.

CREATE TABLE gigs (
  id         INTEGER PRIMARY KEY,
  source     TEXT    NOT NULL,
  ext_id     TEXT    NOT NULL,
  title      TEXT    NOT NULL,
  company    TEXT    NOT NULL DEFAULT '',
  url        TEXT    NOT NULL,
  budget     TEXT    NOT NULL DEFAULT '',
  summary    TEXT    NOT NULL DEFAULT '',
  kind       TEXT    NOT NULL DEFAULT 'job' CHECK (kind IN ('job', 'contract', 'request')),
  score      INTEGER NOT NULL DEFAULT 0,
  status     TEXT    NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'saved', 'applied', 'skip')),
  posted_at  TEXT,
  fetched_at TEXT    NOT NULL,
  UNIQUE (source, ext_id)
);
CREATE INDEX gigs_status ON gigs (status, score DESC, posted_at DESC);

CREATE TABLE gig_sources (
  source     TEXT PRIMARY KEY,
  last_ok_at TEXT,
  last_error TEXT
);
