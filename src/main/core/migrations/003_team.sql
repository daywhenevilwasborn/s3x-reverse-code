-- The shared mode: versions that were published, who of the team is online, and the oldest version allowed to write.

CREATE TABLE app_release (
  version      TEXT PRIMARY KEY,
  commit_sha   TEXT NOT NULL DEFAULT '',
  summary      TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL
);

CREATE TABLE team_presence (
  member   TEXT PRIMARY KEY,
  role     TEXT NOT NULL DEFAULT 'member',
  version  TEXT NOT NULL DEFAULT '',
  seen_at  TEXT NOT NULL
);

CREATE TABLE team_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
