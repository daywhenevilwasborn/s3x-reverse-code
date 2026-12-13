/**
 * The lead value model (13.12, the plan «Живое обучение», weeks 3–6: «модель ценности лидов»). Which leads answer a
 * letter, learned from the letters already sent: a logistic regression over what the site check and the finder keep
 * about a lead (its problems, builder, age, activity, ads, trade). The arithmetic runs in the Rust core
 * (native/s3x-core/src/value.rs) with this file's twin as the fallback — the same numbers either way.
 *
 * It trains only when at least MIN_POSITIVES leads answered (an answer = the lead replied, called or was won); until
 * then it says how many answers it still needs and changes nothing. Its quality is measured on held-out leads (5-fold
 * AUC); the queue may use it only when that is at least USEFUL_AUC — and that step is the owner's to switch on.
 */
import type { Db } from '@main/db/connection';
import { core, out, put } from '@main/native/core';
import { hasTable } from '@main/db/util';

export const MIN_POSITIVES = 8;
export const MIN_NEGATIVES = 40;
export const USEFUL_AUC = 0.65;
/** a letter is «silent» only after two weeks without an answer: younger ones are not counted at all */
export const SILENT_AFTER_DAYS = 14;
const DAY = 86_400_000;
const L2 = 0.05;
const ITERS = 1500;
const LR = 0.3;

const PROBLEMS = ['no_booking', 'slow', 'no_https', 'cert', 'broken_links', 'broken_media', 'no_mobile', 'dated', 'outdated_cms', 'no_tel', 'raw_code', 'placeholder'] as const;
const TRADES: readonly [string, RegExp][] = [
  ['еда', /bakery|cafe|coffee|restaurant|pizza|deli|food|bar\b/i],
  ['красота', /salon|barber|beauty|nail|spa|tattoo|lash|brow/i],
  ['здоровье', /dent|chiro|physio|massage|clinic|therap|optom/i],
  ['спорт', /yoga|pilates|gym|fitness|martial|boxing|dance/i],
  ['магазин', /florist|gallery|shop|boutique|store|jewel/i],
];

export const FEATURES: readonly string[] = [
  ...PROBLEMS.map((p) => `проблема ${p}`),
  'сайт на конструкторе',
  'возраст © (лет, до 10)',
  'сайт обновляли за полгода',
  'реклама Google',
  'реклама Meta',
  ...TRADES.map(([t]) => `ниша: ${t}`),
];

export interface LeadFacts {
  niche: string;
  screen_detail: string;
}

/** The lead's numbers in the order of FEATURES. */
export function leadFeatures(l: LeadFacts, now: Date): number[] {
  let d: { problems?: string[]; builder?: string | null; year?: number | null; signals?: { fresh?: string | null; googleAds?: boolean; metaAds?: boolean } } = {};
  try {
    d = JSON.parse(l.screen_detail || '{}') as typeof d;
  } catch {
    d = {};
  }
  const problems = new Set(Array.isArray(d.problems) ? d.problems : []);
  const age = typeof d.year === 'number' ? Math.max(0, Math.min(10, now.getFullYear() - d.year)) / 10 : 0;
  const fresh = d.signals?.fresh ? Number(now.getTime() - new Date(d.signals.fresh).getTime() <= 183 * DAY) : 0;
  return [
    ...PROBLEMS.map((p) => (problems.has(p) ? 1 : 0)),
    d.builder ? 1 : 0,
    age,
    fresh,
    d.signals?.googleAds ? 1 : 0,
    d.signals?.metaAds ? 1 : 0,
    ...TRADES.map(([, re]) => (re.test(l.niche) ? 1 : 0)),
  ];
}

// ---- the twin of value.rs (the same arithmetic in the same order) ----

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

export function fitTs(x: number[], y: number[], cols: number, l2: number, iters: number, lr: number, posWeight: number): number[] {
  const rows = y.length;
  const w = new Array<number>(cols + 1).fill(0);
  if (rows === 0 || cols === 0 || x.length < rows * cols) return w;
  const grad = new Array<number>(cols + 1).fill(0);
  for (let it = 0; it < iters; it += 1) {
    grad.fill(0);
    for (let i = 0; i < rows; i += 1) {
      let z = w[0]!;
      for (let j = 0; j < cols; j += 1) z += w[j + 1]! * x[i * cols + j]!;
      const weight = y[i]! > 0.5 ? posWeight : 1;
      const e = (sigmoid(z) - y[i]!) * weight;
      grad[0]! += e;
      for (let j = 0; j < cols; j += 1) grad[j + 1]! += e * x[i * cols + j]!;
    }
    for (let j = 0; j <= cols; j += 1) {
      let g = grad[j]! / rows;
      if (j > 0) g += l2 * w[j]!;
      w[j]! -= lr * g;
    }
  }
  return w;
}

export function scoreTs(w: number[], x: number[], cols: number): number[] {
  if (cols === 0 || w.length < cols + 1) return [];
  const rows = Math.floor(x.length / cols);
  const outv: number[] = [];
  for (let i = 0; i < rows; i += 1) {
    let z = w[0]!;
    for (let j = 0; j < cols; j += 1) z += w[j + 1]! * x[i * cols + j]!;
    outv.push(sigmoid(z));
  }
  return outv;
}

/** Fit on the core when it has the model, else here. */
export function fit(x: number[], y: number[], cols: number, posWeight: number): { w: number[]; engine: 'rust' | 'ts' } {
  const c = core();
  if (c?.value_fit) {
    const n = c.value_fit(put(c, x), x.length, put(c, y), y.length, cols, L2, ITERS, LR, posWeight);
    return { w: out(c, n), engine: 'rust' };
  }
  return { w: fitTs(x, y, cols, L2, ITERS, LR, posWeight), engine: 'ts' };
}

export function score(w: number[], x: number[], cols: number): number[] {
  const c = core();
  if (c?.value_score) {
    const n = c.value_score(put(c, w), w.length, put(c, x), x.length, cols);
    return out(c, n);
  }
  return scoreTs(w, x, cols);
}

/** The area under the ROC curve: the chance a random answering lead scores above a random silent one (ties half). */
export function auc(scores: number[], labels: number[]): number | null {
  const pos = scores.filter((_, i) => labels[i]! > 0.5);
  const neg = scores.filter((_, i) => labels[i]! <= 0.5);
  if (!pos.length || !neg.length) return null;
  let wins = 0;
  for (const p of pos) for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

export interface LeadValueData {
  x: number[];
  y: number[];
  rows: number;
  positives: number;
}

/** The letters already decided by the world: answered (1) or silent for two weeks, said «no» or bounced (0). */
export function leadValueData(db: Db, now: Date): LeadValueData {
  const empty = { x: [], y: [], rows: 0, positives: 0 };
  if (!hasTable(db, 'agent_outbox') || !hasTable(db, 'leads')) return empty;
  const old = new Date(now.getTime() - SILENT_AFTER_DAYS * DAY).toISOString();
  const rows = db
    .prepare(
      `SELECT l.id, COALESCE(l.niche, '') AS niche, COALESCE(l.screen_detail, '') AS screen_detail, l.status, o.sent_at
         FROM agent_outbox o JOIN leads l ON l.id = o.lead_id WHERE o.status = 'sent' AND o.sent_at IS NOT NULL GROUP BY l.id`,
    )
    .all() as (LeadFacts & { id: number; status: string; sent_at: string })[];
  const x: number[] = [];
  const y: number[] = [];
  for (const r of rows) {
    const answered = r.status === 'replied' || r.status === 'call' || r.status === 'won';
    if (!answered && r.sent_at > old) continue; // too young to call it silent
    x.push(...leadFeatures(r, now));
    y.push(answered ? 1 : 0);
  }
  return { x, y, rows: y.length, positives: y.filter((v) => v > 0.5).length };
}

/** 5-fold AUC: each fold scored by a model that never saw it. */
export function heldOutAuc(d: LeadValueData, cols: number): number | null {
  const k = 5;
  const scores = new Array<number>(d.rows).fill(0);
  for (let f = 0; f < k; f += 1) {
    const tx: number[] = [];
    const ty: number[] = [];
    const vx: number[] = [];
    const vi: number[] = [];
    for (let i = 0; i < d.rows; i += 1) {
      const row = d.x.slice(i * cols, (i + 1) * cols);
      if (i % k === f) {
        vx.push(...row);
        vi.push(i);
      } else {
        tx.push(...row);
        ty.push(d.y[i]!);
      }
    }
    const pos = ty.filter((v) => v > 0.5).length;
    const { w } = fit(tx, ty, cols, pos ? (ty.length - pos) / pos : 1);
    score(w, vx, cols).forEach((s, j) => (scores[vi[j]!] = s));
  }
  return auc(scores, d.y);
}

export interface LeadValueState {
  /** waiting: not enough answers yet; weak: trained, but not better than chance enough; useful: may order the queue */
  state: 'waiting' | 'weak' | 'useful';
  rows: number;
  positives: number;
  /** answers still needed before the first training */
  need: number;
  auc: number | null;
  trainedAt: string | null;
  engine: string;
  /** the strongest features, with their sign: what makes a lead answer */
  top: { feature: string; weight: number }[];
}

/** Train when there is enough, once a week or when the answers grew; returns the current state either way. */
export function trainLeadValue(db: Db, now: Date): LeadValueState {
  const d = leadValueData(db, now);
  const cols = FEATURES.length;
  const last = hasTable(db, 'lead_value_models')
    ? (db.prepare('SELECT trained_at, rows, positives, auc, weights, engine FROM lead_value_models ORDER BY id DESC LIMIT 1').get() as
        | { trained_at: string; rows: number; positives: number; auc: number | null; weights: string; engine: string }
        | undefined)
    : undefined;
  const enough = d.positives >= MIN_POSITIVES && d.rows - d.positives >= MIN_NEGATIVES;
  const stale = !last || last.positives !== d.positives || last.trained_at <= new Date(now.getTime() - 7 * DAY).toISOString();
  if (enough && stale && hasTable(db, 'lead_value_models')) {
    const { w, engine } = fit(d.x, d.y, cols, (d.rows - d.positives) / d.positives);
    const a = heldOutAuc(d, cols);
    db.prepare('INSERT INTO lead_value_models (trained_at, rows, positives, auc, features, weights, engine) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      now.toISOString(),
      d.rows,
      d.positives,
      a,
      JSON.stringify(FEATURES),
      JSON.stringify(w),
      engine,
    );
  }
  return leadValueState(db, now);
}

export function leadValueState(db: Db, now: Date): LeadValueState {
  const d = leadValueData(db, now);
  const last = hasTable(db, 'lead_value_models')
    ? (db.prepare('SELECT trained_at, auc, weights, engine FROM lead_value_models ORDER BY id DESC LIMIT 1').get() as
        | { trained_at: string; auc: number | null; weights: string; engine: string }
        | undefined)
    : undefined;
  const need = Math.max(0, MIN_POSITIVES - d.positives);
  if (!last) return { state: 'waiting', rows: d.rows, positives: d.positives, need, auc: null, trainedAt: null, engine: '', top: [] };
  let w: number[] = [];
  try {
    w = JSON.parse(last.weights) as number[];
  } catch {
    w = [];
  }
  const top = FEATURES.map((feature, i) => ({ feature, weight: Math.round((w[i + 1] ?? 0) * 100) / 100 }))
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
    .slice(0, 5);
  return {
    state: last.auc !== null && last.auc >= USEFUL_AUC ? 'useful' : 'weak',
    rows: d.rows,
    positives: d.positives,
    need,
    auc: last.auc,
    trainedAt: last.trained_at,
    engine: last.engine,
    top,
  };
}
