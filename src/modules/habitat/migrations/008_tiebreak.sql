-- 15.12.2026: the third key's word on a lesson the two keys split on (habitat/service.ts): an engine of a third family,
-- asked only on a split; with it the lesson is decided two against one, like any agreed lesson.
CREATE TABLE habitat_tiebreaks (
  proposal_id INTEGER PRIMARY KEY REFERENCES agent_proposals (id) ON DELETE CASCADE,
  verdict     TEXT    NOT NULL CHECK (verdict IN ('accept', 'reject')),
  p           REAL    NOT NULL,
  reason      TEXT    NOT NULL DEFAULT '',
  model       TEXT    NOT NULL DEFAULT '',
  at          TEXT    NOT NULL
);
