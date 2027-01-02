import type { Db } from '@main/db/connection';
import type { RuleId, RuleResult } from './checklist';

/**
 * What the history says: for every checked token, how its price moved after the check — one hour and six hours
 * later, by the nearest snapshot — grouped by the checklist's score and by each rule's verdict. This is the honest test
 * of the Axiom checklist on our own data: if «clean» coins do not do better than «dirty» ones, the rule is noise and the
 * office must stop trusting it. Only facts from the database; nothing is estimated.
 */
export interface Outcome {
  n: number;
  /** median change, % */
  median: number | null;
  /** share that at least doubled (≥ +100%) */
  doubled: number | null;
  /** share that lost most of their value (≤ −80%) */
  died: number | null;
}

export interface EdgeReport {
  horizonMin: number;
  byScore: { bucket: string; outcome: Outcome }[];
  byRule: { rule: RuleId; ok: Outcome; bad: Outcome }[];
  /** all checked tokens together: the baseline a rule must beat */
  all: Outcome;
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return Math.round((s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2) * 10) / 10;
};
export function outcomeOf(changes: number[]): Outcome {
  const n = changes.length;
  return {
    n,
    median: median(changes),
    doubled: n ? Math.round((changes.filter((c) => c >= 100).length / n) * 1000) / 10 : null,
    died: n ? Math.round((changes.filter((c) => c <= -80).length / n) * 1000) / 10 : null,
  };
}

export const SCORE_BUCKETS: { label: string; lo: number; hi: number }[] = [
  { label: '0–39', lo: 0, hi: 39 },
  { label: '40–69', lo: 40, hi: 69 },
  { label: '70–100', lo: 70, hi: 100 },
];

/** Change in % from the snapshot nearest the check to the one nearest `horizonMin` later (within a quarter of it). */
export function edgeReport(db: Db, horizonMin: number): EdgeReport {
  // only the coins with a price at two moments: of 67 thousand checked ones 1 500 have it, and asking for each took a second
  const tokens = db
    .prepare(
      `SELECT id, score, checklist, checked_at FROM pulse_tokens WHERE checklist IS NOT NULL AND checked_at IS NOT NULL
         AND id IN (SELECT token_id FROM pulse_snapshots WHERE price_usd IS NOT NULL GROUP BY token_id HAVING COUNT(*) > 1)`,
    )
    .all() as { id: number; score: number | null; checklist: string; checked_at: string }[];
  const snap = db.prepare('SELECT at, price_usd FROM pulse_snapshots WHERE token_id = ? AND price_usd IS NOT NULL ORDER BY at');
  const rows: { score: number | null; rules: RuleResult[]; change: number }[] = [];
  const slack = horizonMin * 0.25 * 60_000;
  for (const t of tokens) {
    const points = snap.all(t.id) as { at: string; price_usd: number }[];
    if (points.length < 2) continue;
    const at0 = new Date(t.checked_at).getTime();
    const nearest = (target: number) => {
      let best: { p: number; d: number } | null = null;
      for (const p of points) {
        const d = Math.abs(new Date(p.at).getTime() - target);
        if (!best || d < best.d) best = { p: p.price_usd, d };
      }
      return best;
    };
    const a = nearest(at0);
    const b = nearest(at0 + horizonMin * 60_000);
    if (!a || !b || a.d > slack || b.d > slack || a.p <= 0) continue;
    let rules: RuleResult[] = [];
    try {
      rules = JSON.parse(t.checklist) as RuleResult[];
    } catch {
      continue;
    }
    rows.push({ score: t.score, rules, change: ((b.p - a.p) / a.p) * 100 });
  }
  const ruleIds = [...new Set(rows.flatMap((r) => r.rules.map((x) => x.id)))];
  return {
    horizonMin,
    all: outcomeOf(rows.map((r) => r.change)),
    byScore: SCORE_BUCKETS.map((b) => ({ bucket: b.label, outcome: outcomeOf(rows.filter((r) => r.score !== null && r.score >= b.lo && r.score <= b.hi).map((r) => r.change)) })),
    byRule: ruleIds.map((rule) => ({
      rule,
      ok: outcomeOf(rows.filter((r) => r.rules.some((x) => x.id === rule && x.state === 'ok')).map((r) => r.change)),
      bad: outcomeOf(rows.filter((r) => r.rules.some((x) => x.id === rule && x.state === 'bad')).map((r) => r.change)),
    })),
  };
}

/** The report as plain lines for an agent's evidence. */
export function edgeText(r: EdgeReport): string {
  const o = (x: Outcome) => (x.n ? `n=${x.n}, медиана ${x.median}%, удвоились ${x.doubled}%, умерли ${x.died}%` : 'нет данных');
  return [
    `Горизонт ${r.horizonMin} мин после проверки. Все проверенные: ${o(r.all)}.`,
    ...r.byScore.map((b) => `Оценка ${b.bucket}: ${o(b.outcome)}`),
    ...r.byRule.filter((x) => x.ok.n + x.bad.n >= 5).map((x) => `Правило ${x.rule}: норма → ${o(x.ok)}; красный флаг → ${o(x.bad)}`),
  ].join('\n');
}
