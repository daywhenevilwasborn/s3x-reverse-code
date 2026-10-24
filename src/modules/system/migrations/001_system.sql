-- System voice: conversations, rolling summaries and the error log.

CREATE TABLE chat_messages (
  id           INTEGER PRIMARY KEY,
  conversation TEXT    NOT NULL,
  role         TEXT    NOT NULL CHECK (role IN ('user', 'assistant')),
  content      TEXT    NOT NULL,
  meta         TEXT    NOT NULL DEFAULT '{}',
  created_at   TEXT    NOT NULL
);
CREATE INDEX chat_messages_conversation ON chat_messages (conversation, id);

CREATE TABLE chat_summaries (
  conversation TEXT PRIMARY KEY,
  summary      TEXT    NOT NULL,
  upto_id      INTEGER NOT NULL,
  updated_at   TEXT    NOT NULL
);

CREATE TABLE error_log (
  id           INTEGER PRIMARY KEY,
  message_id   INTEGER REFERENCES chat_messages (id) ON DELETE SET NULL,
  question     TEXT    NOT NULL,
  answer       TEXT    NOT NULL,
  comment      TEXT    NOT NULL DEFAULT '',
  rule         TEXT    NOT NULL DEFAULT '',
  rule_applied INTEGER NOT NULL DEFAULT 0 CHECK (rule_applied IN (0, 1)),
  created_at   TEXT    NOT NULL
);
