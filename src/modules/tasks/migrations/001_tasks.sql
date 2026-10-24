-- Tasks. `project_id` is a soft reference to the projects module (no FK: modules stay independent).

CREATE TABLE tasks (
  id          INTEGER PRIMARY KEY,
  title       TEXT    NOT NULL,
  notes       TEXT    NOT NULL DEFAULT '',
  due_on      TEXT,
  due_time    TEXT,
  priority    INTEGER NOT NULL DEFAULT 2 CHECK (priority IN (1, 2, 3)),
  project_id  INTEGER,
  repeat      TEXT    NOT NULL DEFAULT 'none' CHECK (repeat IN ('none', 'daily', 'weekly')),
  status      TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'archived')),
  done_at     TEXT,
  search_text TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL
);
CREATE INDEX tasks_status_due ON tasks (status, due_on);
CREATE INDEX tasks_project ON tasks (project_id);
