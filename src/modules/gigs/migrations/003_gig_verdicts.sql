-- An order read in full by a terminal (Useme lets only a browser in since 17.12): does it suit us and why, our price and
-- term, then the owner's yes or no with his reason. These rows are the examples the next orders are judged by, so an order
-- with a verdict is never cleaned away.
CREATE TABLE gig_verdicts (
  gig_id      INTEGER PRIMARY KEY,
  fit         INTEGER NOT NULL CHECK (fit IN (0, 1)),
  why         TEXT    NOT NULL,
  price       INTEGER,
  days        INTEGER,
  judged_at   TEXT    NOT NULL,
  answer      TEXT    NOT NULL DEFAULT '' CHECK (answer IN ('', 'yes', 'no')),
  answer_why  TEXT    NOT NULL DEFAULT '',
  answered_at TEXT
);
