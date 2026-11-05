-- The pulse of background jobs: each job says «worked» or «broke»; a break becomes a toast instead of a silent stop.

CREATE TABLE job_health (
  job          TEXT PRIMARY KEY,
  label        TEXT NOT NULL DEFAULT '',
  ok           INTEGER NOT NULL DEFAULT 1,
  fails        INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT NOT NULL DEFAULT '',
  hint         TEXT NOT NULL DEFAULT '',
  last_ok_at   TEXT,
  failing_since TEXT,
  notified_at  TEXT,
  checked_at   TEXT NOT NULL
);
