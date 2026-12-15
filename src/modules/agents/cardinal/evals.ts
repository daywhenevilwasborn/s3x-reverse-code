/**
 * The quality screen's «Оценка» part: how the office measures its own judges, not only its workers.
 *  - the keys' exam: the same frozen questions every week (habitat_exam_*), accuracy and Brier per run, the pass bar;
 *  - calibration of the newest run: when a key says «70 %», is it right about 70 % of the time;
 *  - its misses, with the key's own reason, so a wrong answer can be read and not only counted;
 *  - each letter check's precision: letters a reviewer took off with the remark (the check was right) against letters
 *    released over it (the check was wrong), from check-audit.ts, the same numbers the reflection uses;
 *  - the Eye's reviews of commits, from code-review.ts.
 * Everything is read from rows that are already there; nothing here asks a model.
 */
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { truncate } from '@shared/text';
import type { ExamSummary } from '../../habitat/contract';
import { brier, GATE, type Scored } from '@modules/habitat/api';
import { checkAudit, doubtfulChecks } from './check-audit';
import { reviewStats, type ReviewStats } from '../run/code-review';

export interface ExamPoint {
  run: number;
  at: string;
  /** the question set: runs compare only within one set */
  set: number;
  /** questions both keys answered */
  n: number;
  /** questions asked of each key, and how many came back without a number */
  asked: number;
  silent: number;
  pair: number | null;
  brier: number | null;
  llivel: number | null;
  eye: number | null;
}

export interface CalibrationBin {
  lo: number;
  hi: number;
  n: number;
  /** the mean probability the keys gave in this bin */
  said: number;
  /** the share that really was «yes» */
  was: number;
}

export interface ExamMiss {
  domain: 'letter' | 'task';
  /** the pair's probability that the answer is «yes» */
  p: number;
  truth: 0 | 1;
  /** the reason of the key that was further off */
  reason: string;
}

export interface CheckPrecision {
  kind: string;
  upheld: number;
  overruled: number;
  /** upheld / (upheld + overruled) */
  precision: number;
  doubtful: boolean;
}

export interface QualityEvals {
  exams: ExamPoint[];
  gate: { pair: number; each: number; items: number };
  calibration: { run: number; n: number; brier: number | null; bins: CalibrationBin[] } | null;
  misses: ExamMiss[];
  checks: CheckPrecision[];
  reviews: ReviewStats | null;
}

const BINS = 5;

/** Five equal bins over 0–1; an empty bin stays in the list with n 0 so the chart keeps its scale. */
export function calibrationBins(rows: readonly Scored[]): CalibrationBin[] {
  const bins = Array.from({ length: BINS }, (_, i) => ({ lo: i / BINS, hi: (i + 1) / BINS, n: 0, said: 0, was: 0 }));
  for (const r of rows) {
    const b = bins[Math.min(BINS - 1, Math.floor(r.p * BINS))]!;
    b.n += 1;
    b.said += r.p;
    b.was += r.truth;
  }
  return bins.map((b) => (b.n ? { ...b, said: b.said / b.n, was: b.was / b.n } : b));
}

interface AnswerRow {
  item_id: number;
  key: string;
  p: number | null;
  reason: string;
  truth: 0 | 1;
  domain: 'letter' | 'task';
}

function summaryOf(text: string): ExamSummary | null {
  try {
    const s = text ? (JSON.parse(text) as ExamSummary) : null;
    return s && s.pair && s.keys?.llivel && s.keys?.eye ? s : null;
  } catch {
    return null;
  }
}

function examPart(db: Db): Pick<QualityEvals, 'exams' | 'calibration' | 'misses'> {
  if (!hasTable(db, 'habitat_exam_runs') || !hasTable(db, 'habitat_exam_answers')) return { exams: [], calibration: null, misses: [] };
  const runs = db
    .prepare("SELECT id, set_no, finished_at, summary FROM habitat_exam_runs WHERE status = 'done' AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 12")
    .all() as { id: number; set_no: number; finished_at: string; summary: string }[];
  const answers = db.prepare(
    'SELECT a.item_id, a.key, a.p, a.reason, i.truth, i.domain FROM habitat_exam_answers a JOIN habitat_exam_items i ON i.id = a.item_id WHERE a.run_id = ?',
  );
  const exams: ExamPoint[] = [];
  let calibration: QualityEvals['calibration'] = null;
  let misses: ExamMiss[] = [];
  for (const run of runs) {
    const rows = answers.all(run.id) as AnswerRow[];
    const right = (key: string): number | null => {
      const list = rows.filter((r) => r.key === key && r.p !== null);
      return list.length ? list.filter((r) => ((r.p as number) >= 0.5 ? 1 : 0) === r.truth).length / list.length : null;
    };
    // the pair: questions both keys answered, the mean of their two numbers (as habitat scoreRun does)
    const items = new Map<number, AnswerRow[]>();
    for (const r of rows) if (r.p !== null) items.set(r.item_id, [...(items.get(r.item_id) ?? []), r]);
    const both = [...items.values()].filter((list) => list.length >= 2);
    const pair: Scored[] = both.map((list) => ({ p: list.reduce((s, r) => s + (r.p as number), 0) / list.length, truth: list[0]!.truth }));
    const keys = new Set(rows.map((r) => r.key)).size || 1;
    // the habitat's own numbers of the run when it wrote them, so this screen and «Среда» never disagree
    const own = summaryOf(run.summary);
    exams.push({
      run: run.id,
      at: run.finished_at,
      set: run.set_no,
      n: own?.pair.n ?? pair.length,
      asked: rows.length ? Math.round(rows.length / keys) : (own?.keys.llivel.n ?? 0),
      silent: rows.filter((r) => r.p === null).length,
      pair: own ? own.pair.agree : pair.length ? pair.filter((r) => (r.p >= 0.5 ? 1 : 0) === r.truth).length / pair.length : null,
      brier: own ? own.pair.brier : brier(pair),
      llivel: own ? own.keys.llivel.agree : right('llivel'),
      eye: own ? own.keys.eye.agree : right('eye'),
    });
    if (calibration === null && pair.length) {
      calibration = { run: run.id, n: pair.length, brier: brier(pair), bins: calibrationBins(pair) };
      misses = both
        .map((list) => {
          const p = list.reduce((s, r) => s + (r.p as number), 0) / list.length;
          const worst = [...list].sort((a, b) => Math.abs((b.p as number) - b.truth) - Math.abs((a.p as number) - a.truth))[0]!;
          return { domain: worst.domain, p, truth: worst.truth, reason: truncate(worst.reason.replace(/\s+/g, ' ').trim(), 220) };
        })
        .filter((m) => (m.p >= 0.5 ? 1 : 0) !== m.truth)
        .sort((a, b) => Math.abs(b.p - b.truth) - Math.abs(a.p - a.truth))
        .slice(0, 5);
    }
  }
  return { exams: exams.reverse(), calibration, misses };
}

export function qualityEvals(db: Db, since: string): QualityEvals {
  const audit = checkAudit(db, since);
  const doubtful = new Set(doubtfulChecks(audit).map((c) => c.kind));
  const checks = audit
    .filter((c) => c.upheld + c.overruled > 0)
    .map((c) => ({ kind: c.kind, upheld: c.upheld, overruled: c.overruled, precision: c.upheld / (c.upheld + c.overruled), doubtful: doubtful.has(c.kind) }))
    .sort((a, b) => b.upheld + b.overruled - (a.upheld + a.overruled) || a.kind.localeCompare(b.kind))
    .slice(0, 8);
  const reviews = hasTable(db, 'code_reviews') ? reviewStats(db, since) : null;
  return {
    ...examPart(db),
    gate: { pair: GATE.pair, each: GATE.each, items: GATE.items },
    checks,
    reviews: reviews && reviews.reviewed + reviews.waiting > 0 ? reviews : null,
  };
}
