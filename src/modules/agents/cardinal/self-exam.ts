import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { DRIVE_IDS, systemDrives } from './drives';

/**
 * The Cardinal on its own exam. A quest of the headquarters names the deficit it aims at (system-learning.ts: «дефицит:
 * …»); a week after the quest is done, the daily snapshots (system_drives) say whether that deficit went down. The share
 * of quests that moved their own number is the headquarters' grade — read by code from the records, never reported by
 * a model. Fewer than EXAM_MIN judged quests: no grade, and the map shows the part as a blind spot.
 *
 * «Moved» is a change of the trend, not of two points: a deficit that was already falling would credit any quest done
 * on the way. The slope of the week after the quest must be lower than the slope of the week before it; a week with
 * fewer than SLOPE_POINTS snapshots is not judged («не проверено»), never guessed.
 */
export const EXAM_MIN = 3;
/** snapshots a week needs for its slope */
export const SLOPE_POINTS = 3;
/** how much lower the slope after must be, in deficit per day (≈ 0.02 a week) */
const SLOPE_GAIN = 0.003;
const DAY_MS = 86_400_000;
const WEEK = 7 * DAY_MS;

/** Least-squares slope of the deficit per day; null for fewer than SLOPE_POINTS points or all on one day. */
export function slopeOf(points: readonly { day: string; deficit: number }[]): number | null {
  if (points.length < SLOPE_POINTS) return null;
  const xs = points.map((p) => Date.parse(`${p.day}T00:00:00Z`) / DAY_MS);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = points.reduce((a, p) => a + p.deficit, 0) / points.length;
  let num = 0;
  let den = 0;
  points.forEach((p, i) => {
    num += (xs[i]! - mx) * (p.deficit - my);
    den += (xs[i]! - mx) ** 2;
  });
  return den === 0 ? null : num / den;
}

export interface QuestExam {
  judged: number;
  moved: number;
}

export function questExam(db: Db, now: Date): QuestExam {
  if (!hasTable(db, 'archive_quests') || !hasTable(db, 'system_drives')) return { judged: 0, moved: 0 };
  const drives = systemDrives(db, now);
  const quests = db
    .prepare("SELECT q.done_at AS doneAt, p.why FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id WHERE q.done_at IS NOT NULL AND q.done_at <= ?")
    .all(new Date(now.getTime() - WEEK).toISOString()) as { doneAt: string; why: string }[];
  const week = db.prepare('SELECT day, deficit FROM system_drives WHERE drive = ? AND day >= ? AND day <= ? AND deficit IS NOT NULL ORDER BY day');
  let judged = 0;
  let moved = 0;
  for (const q of quests) {
    const aim = /дефицит:\s*([^)]+)\)/i.exec(q.why)?.[1]?.toLowerCase() ?? '';
    // the id first (every drive has one), then the title of a drive measured now
    const id = aim ? (DRIVE_IDS.find((x) => aim.includes(x)) ?? drives.find((x) => aim.includes(x.title.toLowerCase()))?.id) : undefined;
    if (!id) continue;
    const done = Date.parse(q.doneAt);
    const day = (t: number): string => new Date(t).toISOString().slice(0, 10);
    const b = slopeOf(week.all(id, day(done - WEEK), day(done)) as { day: string; deficit: number }[]);
    const a = slopeOf(week.all(id, day(done), day(done + WEEK)) as { day: string; deficit: number }[]);
    if (b === null || a === null) continue;
    judged++;
    if (a < b - SLOPE_GAIN) moved++;
  }
  return { judged, moved };
}
