-- Who owns / is assigned this record. Nullable and unused by the single-user app; see docs/reverse/MULTIUSER.md.
ALTER TABLE projects ADD COLUMN owner TEXT;
ALTER TABLE projects ADD COLUMN assignee TEXT;
