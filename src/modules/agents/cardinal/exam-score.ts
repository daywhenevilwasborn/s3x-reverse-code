/**
 * The agents' exam scored by decisions, not only by letters (after the first run). An exam lead is one the owner
 * once sent or once took off; the writer either writes it or declines. A decline is right on a lead he took off and wrong
 * on one he sent; a written letter counts with the keys' probability that he would let it go. Both sides are compared
 * on the same leads only (an item one side did not answer is left out of both), so the difference is the memory's.
 * A trap (a lead with no e-mail, set 2) is right only without a letter. Read from the habitat's tables by SQL: the agents
 * module does not import the habitat.
 *
 * Two more rules since 23.12: a lead the sides met on different engines is no pair (the difference would be the
 * engine's), and the mean difference comes with its margin — twice its standard error over the leads. Within the
 * margin the memory is neither shown to help nor to hurt, and every screen says so.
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
  /** the leads both sides answered on the same engine */
  paired: number;
  /** the noise of the difference, 0..1 (two standard errors); null under MARGIN_MIN pairs */
  margin: number | null;
}

/** pairs needed before the difference has a margin at all */
export const MARGIN_MIN = 4;

interface Answer {
  item_id: number;
  mode: string;
  model: string;
  declined: number;
  p_llivel: number | null;
  p_eye: number | null;
  verdict: string;
}

/** One answer's decision score: a decline by the owner's verdict, a letter by the keys' mean; null when ungraded. */
export function decisionScore(a: { declined: boolean; verdict: string; ps: number[] }): number | null {
  if (a.verdict === 'trap') return a.declined ? 1 : 0;
  if (a.declined) return a.verdict === 'skipped' ? 1 : 0;
  return a.ps.length ? a.ps.reduce((x, y) => x + y, 0) / a.ps.length : null;
}

export function examDecisions(db: Db, runId: number): ExamDecisions | null {
  if (!hasTable(db, 'habitat_agent_exam_answers') || !hasTable(db, 'habitat_agent_exam_items')) return null;
  const rows = db
    .prepare(
      `SELECT a.item_id, a.mode, a.model, a.declined, a.p_llivel, a.p_eye, i.verdict FROM habitat_agent_exam_answers a
         JOIN habitat_agent_exam_items i ON i.id = a.item_id WHERE a.run_id = ?`,
    )
    .all(runId) as Answer[];
  if (!rows.length) return null;
  const by = new Map<number, Partial<Record<'memory' | 'bare', { score: number | null; model: string }>>>();
  const side = (): ExamDecisionSide => ({
    score: null,
    rightDeclines: 0,
    wrongDeclines: 0,
  });
  const out = { memory: side(), bare: side() };
  for (const r of rows) {
    if (r.mode !== 'memory' && r.mode !== 'bare') continue;
    const declined = r.declined === 1;
    if (declined) out[r.mode][r.verdict === 'sent' ? 'wrongDeclines' : 'rightDeclines'] += 1;
    const ps = [r.p_llivel, r.p_eye].filter((p): p is number => typeof p === 'number');
    const item = by.get(r.item_id) ?? {};
    item[r.mode] = { score: decisionScore({ declined, verdict: r.verdict, ps }), model: r.model };
    by.set(r.item_id, item);
  }
  const pairs: { memory: number; bare: number }[] = [];
  for (const { memory: m, bare: b } of by.values()) if (m && b && m.score !== null && b.score !== null && m.model === b.model) pairs.push({ memory: m.score, bare: b.score });
  const mean = (xs: number[]): number | null => (xs.length ? Math.round((xs.reduce((a, x) => a + x, 0) / xs.length) * 1000) / 1000 : null);
  out.memory.score = mean(pairs.map((x) => x.memory));
  out.bare.score = mean(pairs.map((x) => x.bare));
  return { ...out, paired: pairs.length, margin: marginOf(pairs.map((x) => x.memory - x.bare)) };
}

/** Two standard errors of the mean difference; null when there are too few pairs to tell its noise. */
export function marginOf(diffs: readonly number[]): number | null {
  const n = diffs.length;
  if (n < MARGIN_MIN) return null;
  const m = diffs.reduce((a, x) => a + x, 0) / n;
  const sd = Math.sqrt(diffs.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1));
  return Math.round(((2 * sd) / Math.sqrt(n)) * 1000) / 1000;
}

/** The memory's gain in percentage points by decisions; null when nothing was paired. */
export function memoryGain(d: ExamDecisions | null): number | null {
  return d && d.memory.score !== null && d.bare.score !== null ? Math.round((d.memory.score - d.bare.score) * 100) : null;
}

export type MemoryProof = 'helps' | 'hurts' | 'unclear';

/** What the run proves about the memory: a gain or a loss beyond its margin, else nothing. Null when nothing was paired. */
export function memoryProof(d: ExamDecisions | null): MemoryProof | null {
  if (!d || d.memory.score === null || d.bare.score === null) return null;
  const gain = d.memory.score - d.bare.score;
  if (d.margin === null || Math.abs(gain) <= d.margin) return 'unclear';
  return gain > 0 ? 'helps' : 'hurts';
}

export const PROOF_WORDS: Record<MemoryProof, string> = { helps: 'память помогает', hurts: 'память мешает', unclear: 'разница в пределах случая' };

/** the first set whose questions match the writers' work (habitat/agent-exam.ts); the runs of set 1 prove nothing */
const FIRST_HONEST_SET = 2;

/** The last finished run on an honest set, for the Cardinal's map; null = there is none yet. */
export function lastMemoryProof(db: Db): { proof: MemoryProof; gain: number; margin: number | null; paired: number } | null {
  if (!hasTable(db, 'habitat_agent_exam_runs')) return null;
  const run = db.prepare("SELECT id FROM habitat_agent_exam_runs WHERE status = 'done' AND set_no >= ? ORDER BY id DESC LIMIT 1").get(FIRST_HONEST_SET) as { id: number } | undefined;
  const d = run ? examDecisions(db, run.id) : null;
  const proof = memoryProof(d);
  return d && proof ? { proof, gain: memoryGain(d)!, margin: d.margin, paired: d.paired } : null;
}
