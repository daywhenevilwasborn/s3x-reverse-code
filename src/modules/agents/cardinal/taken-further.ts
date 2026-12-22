import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';

/**
 * Did the office's work reach anything? A task «with an answer» is not yet a useful one: the Pulse's trader answered
 * «не вхожу» 44 times in two weeks and each counted as useful. Here a task counts by what happened to it after, read
 * from the records by code:
 *
 *   taken   — a letter from it went out, a find of it passed the sieve, a proposal of it was approved, code applied its
 *             answer and something changed («Что сделал код:» with a count above zero), the owner said «хорошо»;
 *   dropped — its letters were all skipped, its finds all dropped, its proposals dismissed, the owner said «плохо», or a
 *             check put a warning on it;
 *   waiting — it has a witness that has not spoken yet (a letter held, a find raw, a proposal undecided);
 *   unseen  — nothing downstream can say (a report read by nobody in the records).
 *
 * The owner's mark speaks first, then a check's warning, then the witnesses.
 */
export type Fate = 'taken' | 'dropped' | 'waiting' | 'unseen';

export interface TakenFurther {
  taken: number;
  dropped: number;
  waiting: number;
  unseen: number;
}

interface Row {
  id: number;
  status: string;
  result: string;
  good: number;
  bad: number;
  sent: number;
  skipped: number;
  held: number;
  found: number;
  kept: number;
  lost: number;
  approved: number;
  dismissed: number;
  proposed: number;
}

/** a check's warning in the result (fact-check, links, letters): the answer was stopped on its way */
const WARNED = /⚠/;
/** the part of a result where code says what it did with the answer (agents/run/runner.ts) */
const CODE_DID = '**Что сделал код:**';

/** Code applied the answer and changed something: a count above zero in what code says it did. */
export function codeApplied(result: string): boolean {
  const at = result.indexOf(CODE_DID);
  return at >= 0 && /(?<![\d.,])[1-9]/.test(result.slice(at + CODE_DID.length));
}

export function fateOf(r: Omit<Row, 'id'>): Fate {
  if (r.good > 0) return 'taken';
  if (r.status === 'failed') return 'dropped';
  if (r.bad > 0) return 'dropped';
  if (r.sent > 0 || r.kept > 0 || r.approved > 0 || codeApplied(r.result)) return 'taken';
  if (r.held > 0 || r.proposed > 0 || r.found > r.kept + r.lost) return 'waiting';
  if (WARNED.test(r.result)) return 'dropped';
  if (r.skipped > 0 || r.lost > 0 || r.dismissed > 0) return 'dropped';
  return 'unseen';
}

/** Each task answered by a model since `since` (of one agent, when given), newest first, with its fate. */
export function fatesOf(db: Db, since: string, agentId?: number, limit = 5000): { id: number; fate: Fate }[] {
  if (!hasTable(db, 'agent_tasks')) return [];
  const has = (t: string): boolean => hasTable(db, t);
  const count = (table: string, where: string): string => (has(table) ? `(SELECT COUNT(*) FROM ${table} x WHERE x.task_id = t.id AND ${where})` : '0');
  const rows = db
    .prepare(
      `SELECT t.id, t.status, t.result AS result,
         ${count('agent_feedback', "x.verdict = 'good'")} AS good,
         ${count('agent_feedback', "x.verdict = 'bad'")} AS bad,
         ${count('agent_outbox', "x.status = 'sent'")} AS sent,
         ${count('agent_outbox', "x.status = 'skipped'")} AS skipped,
         ${count('agent_outbox', "x.status NOT IN ('sent', 'skipped')")} AS held,
         ${count('archive_items', '1')} AS found,
         ${count('archive_items', "x.layer IN ('checked', 'knowledge', 'rule')")} AS kept,
         ${count('archive_items', "x.layer = 'dropped'")} AS lost,
         ${count('agent_proposals', "x.status = 'approved'")} AS approved,
         ${count('agent_proposals', "x.status = 'dismissed'")} AS dismissed,
         ${count('agent_proposals', "x.status = 'proposed'")} AS proposed
       FROM agent_tasks t
       WHERE t.engine_slot IS NOT NULL AND t.updated_at > ? AND t.status IN ('done', 'waiting', 'failed') ${agentId === undefined ? '' : 'AND t.agent_id = ?'}
       ORDER BY t.id DESC LIMIT ?`,
    )
    .all(...(agentId === undefined ? [since, limit] : [since, agentId, limit])) as Row[];
  return rows.map((r) => ({ id: r.id, fate: fateOf(r) }));
}

/** Tasks answered by a model since `since`, by their fate. */
export function takenFurther(db: Db, since: string): TakenFurther {
  const out: TakenFurther = { taken: 0, dropped: 0, waiting: 0, unseen: 0 };
  for (const r of fatesOf(db, since)) out[r.fate] += 1;
  return out;
}
