-- 23.12.2026: Opportunity → Experiment → Business cell. A market signal (a kind of request that keeps coming, with its
-- budget and competition) becomes a hypothesis the owner tests on a small budget, and a paid pilot turns it into a line
-- of work of its own. The opportunities are computed fresh from the requests and the offers every time; only the
-- owner's decisions about them are kept here.
CREATE TABLE venture_opportunities (
  family TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'open',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE venture_experiments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  family TEXT NOT NULL,
  hypothesis TEXT NOT NULL,
  max_offers INTEGER NOT NULL,
  max_hours INTEGER NOT NULL,
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  verdict TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX venture_experiments_family ON venture_experiments (family, status);

CREATE TABLE venture_cells (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  family TEXT NOT NULL,
  experiment_id INTEGER,
  offer TEXT NOT NULL,
  price INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  closed_at TEXT
);
