import type { AppContext } from '@main/core/context';
import type { Db } from '@main/db/connection';

/**
 * The drift guard (the mechanic «Сторож расхождения»). A strategy is admitted on the market it was tested on; when the
 * market of the last day stops looking like the last two weeks, its numbers no longer speak for it. The measure is the
 * population stability index of the coins' check scores (the mix of good and bad launches): under 0.1 the same
 * market, over 0.25 a different one. Over the line the admitted strategies open nothing new on the demo account — the
 * learning trades go on, and the gate opens by itself when the market comes back. Nothing is changed in the lab.
 */
export const DRIFT = {
  refDays: 14,
  nowHours: 24,
  /** checks needed on each side to say anything */
  minRef: 200,
  minNow: 50,
  /** the usual lines of the index */
  watch: 0.1,
  stop: 0.25,
  /** measured again at most this often */
  everyMin: 30,
} as const;

/** score bins: 0–9, 10–19, …, 90–100 */
const EDGES = [10, 20, 30, 40, 50, 60, 70, 80, 90];

const binOf = (x: number, edges: readonly number[]): number => {
  let i = 0;
  while (i < edges.length && x >= edges[i]!) i++;
  return i;
};

/** Population stability index between two samples over fixed bins; empty bins get a small share. Pure. */
export function psi(ref: readonly number[], cur: readonly number[], edges: readonly number[] = EDGES): number {
  const k = edges.length + 1;
  const share = (xs: readonly number[]) => {
    const c = Array.from({ length: k }, () => 0);
    for (const x of xs) c[binOf(x, edges)]!++;
    return c.map((n) => Math.max(n / Math.max(1, xs.length), 1e-4));
  };
  const a = share(cur);
  const e = share(ref);
  let s = 0;
  for (let i = 0; i < k; i++) s += (a[i]! - e[i]!) * Math.log(a[i]! / e[i]!);
  return Math.round(s * 1000) / 1000;
}

export interface Drift {
  psi: number | null;
  refN: number;
  nowN: number;
  at: string;
}

/** The index of the last day's check scores against the two weeks before it; null when either side is too thin. */
export function marketDrift(db: Db, now: Date): Drift {
  const cut = new Date(now.getTime() - DRIFT.nowHours * 3_600_000).toISOString();
  const from = new Date(now.getTime() - DRIFT.refDays * 86_400_000).toISOString();
  const scores = (a: string, b: string) => (db.prepare('SELECT score FROM pulse_checks WHERE at >= ? AND at < ? AND score IS NOT NULL').all(a, b) as { score: number }[]).map((r) => r.score);
  const ref = scores(from, cut);
  const cur = scores(cut, now.toISOString());
  const thin = ref.length < DRIFT.minRef || cur.length < DRIFT.minNow;
  return { psi: thin ? null : psi(ref, cur), refN: ref.length, nowN: cur.length, at: now.toISOString() };
}

/**
 * Whether the admitted strategies may open now. Measured at most every `everyMin`; a change of the verdict is written
 * to the activity log once. Off: always open.
 */
export function driftGate(ctx: AppContext): { hold: boolean; drift: Drift | null } {
  if (!ctx.settings.get().reverse.mechanics.driftGuard) return { hold: false, drift: null };
  const now = ctx.clock.now();
  const raw = ctx.state.get('pulse.drift');
  let d = raw ? (JSON.parse(raw) as Drift & { hold?: boolean }) : null;
  if (!d || now.getTime() - Date.parse(d.at) >= DRIFT.everyMin * 60_000) {
    const fresh = marketDrift(ctx.db, now);
    const hold = fresh.psi !== null && fresh.psi >= DRIFT.stop;
    if ((d?.hold ?? false) !== hold) ctx.activity.add('pulse', hold ? 'pulse.drift.hold' : 'pulse.drift.open', { psi: fresh.psi ?? 0 });
    d = { ...fresh, hold };
    ctx.state.set('pulse.drift', JSON.stringify(d));
  }
  return { hold: d.hold ?? false, drift: d };
}
