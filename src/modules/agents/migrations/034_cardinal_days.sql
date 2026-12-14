-- 14.12.2026: the Cardinal's map keeps its history (Lelouch: «визуальную карту… чтобы можно было понимать, как идёт
-- прогресс»). One row per part of REVERSE per day: its number as shown and its gap to the target, the latest of the
-- day. The map in «Среда» draws the progress from these rows; nothing before 14.12 is made up.
CREATE TABLE cardinal_area_days (
  day TEXT NOT NULL,
  area TEXT NOT NULL,
  value TEXT NOT NULL,
  deficit REAL,
  PRIMARY KEY (day, area)
);
