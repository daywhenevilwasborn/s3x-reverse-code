-- «Сайт с портфолио» (20.11.2026): visits of madetobetouched.pages.dev, collected from its own counter on Cloudflare.
-- No IP addresses: vid is a one-way daily hash made on the site; org is the network's name as Cloudflare reports it.

CREATE TABLE portfolio_visits (
  id         INTEGER PRIMARY KEY,
  pid        TEXT    NOT NULL UNIQUE,
  vid        TEXT    NOT NULL DEFAULT '',
  at         TEXT    NOT NULL,
  ref        TEXT    NOT NULL DEFAULT '',
  src        TEXT    NOT NULL DEFAULT '',
  lang       TEXT    NOT NULL DEFAULT '',
  country    TEXT    NOT NULL DEFAULT '',
  city       TEXT    NOT NULL DEFAULT '',
  region     TEXT    NOT NULL DEFAULT '',
  org        TEXT    NOT NULL DEFAULT '',
  asn        INTEGER NOT NULL DEFAULT 0,
  tz         TEXT    NOT NULL DEFAULT '',
  device     TEXT    NOT NULL DEFAULT '',
  os         TEXT    NOT NULL DEFAULT '',
  browser    TEXT    NOT NULL DEFAULT '',
  sec        INTEGER NOT NULL DEFAULT 0,
  scroll     INTEGER NOT NULL DEFAULT 0,
  -- JSON arrays
  seen       TEXT    NOT NULL DEFAULT '[]',
  clicks     TEXT    NOT NULL DEFAULT '[]',
  -- a company we wrote to, recognised by the network's name: 'watch' (the list on the screen) or 'lead'
  match_kind TEXT    NOT NULL DEFAULT '',
  match_id   INTEGER NOT NULL DEFAULT 0,
  match_name TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX portfolio_visits_at ON portfolio_visits (at);

-- companies to watch for: where Lelouch sent a CV or a letter that carries the portfolio link
CREATE TABLE portfolio_watch (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  note       TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL
);
