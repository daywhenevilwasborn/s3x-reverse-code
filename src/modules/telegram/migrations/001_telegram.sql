-- «Телефон» (22.11.2026): the Eye's Telegram bot for its owner only.
-- tg_meta: the owner's chat id (after pairing), the pairing code's salted digest and expiry, the updates offset, the bot's name.
-- tg_sent: cards already sent to the phone (a held letter, an Altar item), so each one is sent once per version.

CREATE TABLE tg_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE tg_sent (
  key TEXT PRIMARY KEY,
  at  TEXT NOT NULL
);
