-- Leads / outreach.

CREATE TABLE leads (
  id               INTEGER PRIMARY KEY,
  name             TEXT    NOT NULL,
  channel          TEXT    NOT NULL CHECK (channel IN ('facebook', 'instagram', 'email', 'useme', 'other')),
  url              TEXT    NOT NULL DEFAULT '',
  contact          TEXT    NOT NULL DEFAULT '',
  niche            TEXT    NOT NULL DEFAULT '',
  city             TEXT    NOT NULL DEFAULT '',
  language         TEXT    NOT NULL DEFAULT 'pl' CHECK (language IN ('pl', 'en', 'ru')),
  status           TEXT    NOT NULL DEFAULT 'new'
                           CHECK (status IN ('new', 'queued', 'sent', 'replied', 'call', 'won', 'lost', 'paused')),
  notes            TEXT    NOT NULL DEFAULT '',
  last_contact_at  TEXT,
  last_contact_on  TEXT,
  next_followup_on TEXT,
  followups_sent   INTEGER NOT NULL DEFAULT 0,
  cooldown_until   TEXT,
  -- lower-cased (Unicode-aware) copy of the searchable fields; SQLite's LIKE folds ASCII only
  search_text      TEXT    NOT NULL DEFAULT '',
  created_at       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL
);
CREATE INDEX leads_status ON leads (status, next_followup_on);
CREATE INDEX leads_channel ON leads (channel);

-- One row per message the user marked as sent. Kept when a lead is deleted: the daily limits
-- count messages that really went out.
CREATE TABLE outreach_log (
  id              INTEGER PRIMARY KEY,
  lead_id         INTEGER REFERENCES leads (id) ON DELETE SET NULL,
  channel         TEXT    NOT NULL,
  kind            TEXT    NOT NULL CHECK (kind IN ('initial', 'followup')),
  followup_number INTEGER,
  template_id     INTEGER,
  variant_id      INTEGER,
  sent_at         TEXT    NOT NULL,
  day             TEXT    NOT NULL
);
CREATE INDEX outreach_log_day ON outreach_log (day, channel);
CREATE INDEX outreach_log_lead ON outreach_log (lead_id);
CREATE INDEX outreach_log_template ON outreach_log (template_id, sent_at);
