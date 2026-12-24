-- The Cardinal's map as a tree that grows (cardinal/knowledge-tree.ts). Until 23.12 the directions of growth stood in the
-- code and never changed: the scout went round them by turns, found or not. Each direction is now a branch with its
-- visits; one the scout left empty-handed several times dries up, and a new one grows out of a knowledge card.
CREATE TABLE cardinal_branches (
  id INTEGER PRIMARY KEY,
  area TEXT NOT NULL,
  text TEXT NOT NULL,
  -- what to search for on this branch, in English; '' = the part's own queries
  query TEXT NOT NULL DEFAULT '',
  why TEXT NOT NULL DEFAULT '',
  -- the knowledge card it grew out of; NULL = a direction from the code
  card INTEGER,
  grown INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'live' CHECK (state IN ('live', 'dry')),
  visits INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  UNIQUE (area, text)
);
-- the tree by day (the latest count of the day stays): how many nodes work, bear fruit, wait
CREATE TABLE cardinal_tree_days (
  day TEXT PRIMARY KEY,
  taken INTEGER NOT NULL,
  fruit INTEGER NOT NULL,
  growing INTEGER NOT NULL,
  buds INTEGER NOT NULL,
  hollow INTEGER NOT NULL
);
