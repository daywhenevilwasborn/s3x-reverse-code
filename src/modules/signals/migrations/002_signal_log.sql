-- The numbered signal log (001, 002, ...): posts across Telegram and Discord.
CREATE TABLE signal_log (
  id         INTEGER PRIMARY KEY,
  number     INTEGER NOT NULL UNIQUE,
  platform   TEXT    NOT NULL CHECK (platform IN ('telegram', 'discord')),
  -- the sequence the rotation rule applies within; empty = the platform
  thread     TEXT    NOT NULL DEFAULT '',
  model      TEXT    NOT NULL CHECK (model IN ('Llivel', 'Ossorio', 'Qennora', 'Tenellia')),
  sign       TEXT    NOT NULL,
  text       TEXT    NOT NULL DEFAULT '',
  -- a path of a local file, only stored: the app never reads or uploads it
  photo_path TEXT    NOT NULL DEFAULT '',
  status     TEXT    NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready', 'posted')),
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
);
