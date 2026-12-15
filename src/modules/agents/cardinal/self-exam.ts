import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { DRIVE_IDS, systemDrives } from './drives';

/**
 * The Cardinal on its own exam. A quest of the headquarters names the deficit it aims at (system-learning.ts: «дефицит:
 * …»); a week after the quest is done, the daily snapshots (system_drives) say whether that deficit went down. The share
 * of quests that moved their own number is the headquarters' grade — read by code from the records, never reported by
 * a model. Fewer than EXAM_MIN judged quests: no grade, and the map shows the part as a blind spot.
 */
export const EXAM_MIN = 3;
const WEEK = 7 * 86_400_000;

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
  const before = db.prepare('SELECT deficit FROM system_drives WHERE drive = ? AND day <= ? AND deficit IS NOT NULL ORDER BY day DESC LIMIT 1');
  const after = db.prepare('SELECT deficit FROM system_drives WHERE drive = ? AND day >= ? AND deficit IS NOT NULL ORDER BY day LIMIT 1');
  let judged = 0;
  let moved = 0;
  for (const q of quests) {
    const aim = /дефицит:\s*([^)]+)\)/i.exec(q.why)?.[1]?.toLowerCase() ?? '';
    // the id first (every drive has one), then the title of a drive measured now
    const id = aim ? (DRIVE_IDS.find((x) => aim.includes(x)) ?? drives.find((x) => aim.includes(x.title.toLowerCase()))?.id) : undefined;
    if (!id) continue;
    const d = { id };
    const day = q.doneAt.slice(0, 10);
    const later = new Date(Date.parse(q.doneAt) + WEEK).toISOString().slice(0, 10);
    const b = before.get(d.id, day) as { deficit: number } | undefined;
    const a = after.get(d.id, later) as { deficit: number } | undefined;
    if (!b || !a) continue;
    judged++;
    if (a.deficit < b.deficit - 0.02) moved++;
  }
  return { judged, moved };
}
