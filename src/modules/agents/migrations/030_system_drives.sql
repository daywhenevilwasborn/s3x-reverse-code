-- 13.12.2026: the state of S3X://SYSTEM as deficits against set points (drives.ts), one snapshot a day: the trend the
-- quality screen and the headquarters' quests compare with. Code writes it from the records; no model reports here.
CREATE TABLE system_drives (
  day TEXT NOT NULL,
  drive TEXT NOT NULL,
  deficit REAL,
  value TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (day, drive)
);
