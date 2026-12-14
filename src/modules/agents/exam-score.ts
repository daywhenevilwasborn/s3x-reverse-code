/**
 * The agents' exam scored by decisions, not only by letters (14.12, after the first run). An exam lead is one the owner
 * once sent or once took off; the writer either writes it or declines. A decline is right on a lead he took off and wrong
 * on one he sent; a written letter counts with the keys' probability that he would let it go. Both sides are compared
 * on the same leads only (an item one side did not answer is left out of both), so the difference is the memory's.
 * Read from the habitat's tables by SQL: the agents module does not import the habitat.
 */
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';

export interface ExamDecisionSide {
  /** the mean decision score over the leads both sides answered, 0..1; null when there are none */
  score: number | null;
  /** declined a lead the owner took off */
  rightDeclines: number;
  /** declined a lead the owner sent */
  wrongDeclines: number;
}

export interface ExamDecisions {
  memory: ExamDecisionSide;
  bare: ExamDecisionSide;
  /** the leads both sides answered */
  paired: number;
}

interface Answer {
  item_id: number;
  mode: string;
  declined: number;
  p_llivel: number | null;
  p_eye: number | null;
  verdict: string;
}

/** One answer's decision score: a decline by the owner's verdict, a letter by the keys' mean; null when ungraded. */
export function decisionScore(a: { declined: boolean; verdict: string; ps: number[] }): number | null {
  if (a.declined) return a.verdict === 'skipped' ? 1 : 0;
  return a.ps.length ? a.ps.reduce((x, y) => x + y, 0) / a.ps.length : null;
}

export function examDecisions(db: Db, runId: number): ExamDecisions | null {
  if (!hasTable(db, 'habitat_agent_exam_answers') || !hasTable(db, 'habitat_agent_exam_items')) return null;
  const rows = db
    .prepare(
      `SELECT a.item_id, a.mode, a.declined, a.p_llivel, a.p_eye, i.verdict FROM habitat_agent_exam_answers a
         JOIN habitat_agent_exam_items i ON i.id = a.item_id WHERE a.run_id = ?`,
    )
    .all(runId) as Answer[];
  if (!rows.length) return null;
  const by = new Map<number, Partial<Record<'memory' | 'bare', number | null>>>();
  const side = (): ExamDecisionSide => ({
    score: null,
    rightDeclines: 0,
    wrongDeclines: 0,
  });
  const out = { memory: side(), bare: side() };
  for (const r of rows) {
    if (r.mode !== 'memory' && r.mode !== 'bare') continue;
    const declined = r.declined === 1;
    if (declined) out[r.mode][r.verdict === 'skipped' ? 'rightDeclines' : 'wrongDeclines'] += 1;
    const ps = [r.p_llivel, r.p_eye].filter((p): p is number => typeof p === 'number');
    const item = by.get(r.item_id) ?? {};
    item[r.mode] = decisionScore({ declined, verdict: r.verdict, ps });
    by.set(r.item_id, item);
  }
  const pairs = [...by.values()].filter((x): x is Record<'memory' | 'bare', number> => typeof x.memory === 'number' && typeof x.bare === 'number');
  const mean = (xs: number[]): number | null => (xs.length ? Math.round((xs.reduce((a, x) => a + x, 0) / xs.length) * 1000) / 1000 : null);
  out.memory.score = mean(pairs.map((x) => x.memory));
  out.bare.score = mean(pairs.map((x) => x.bare));
  return { ...out, paired: pairs.length };
}

/** The memory's gain in percentage points by decisions; null when nothing was paired. */
export function memoryGain(d: ExamDecisions | null): number | null {
  return d && d.memory.score !== null && d.bare.score !== null ? Math.round((d.memory.score - d.bare.score) * 100) : null;
}
