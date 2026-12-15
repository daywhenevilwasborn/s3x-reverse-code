import type { Db } from '@main/db/connection';
import { NICHES } from './catalog';

/**
 * Lookalikes of the leads who answered (the mechanic «Похожие на ответивших»). Asleep until REPLIES_TO_WAKE real
 * answers exist (a reply, a call, a won deal — an auto-reply is not one): three answers are the least that says
 * anything about who answers. Awake, the finder's own search takes the US states and the niches of those who answered
 * first; everything else stays in the queue behind them, nothing is dropped. Pure but for the read.
 */
export const REPLIES_TO_WAKE = 3;

export interface ReplierProfile {
  n: number;
  /** niche id → answers */
  niches: Map<string, number>;
  /** US state code → answers */
  states: Map<string, number>;
}

export function replierProfile(db: Db): ReplierProfile {
  const rows = db.prepare("SELECT niche, city FROM leads WHERE status IN ('replied', 'call', 'won') AND language = 'en'").all() as { niche: string; city: string }[];
  const niches = new Map<string, number>();
  const states = new Map<string, number>();
  for (const r of rows) {
    const n = NICHES.find((x) => x.lead === r.niche || x.id === r.niche);
    if (n) niches.set(n.id, (niches.get(n.id) ?? 0) + 1);
    const st = /,\s*([A-Z]{2})$/.exec(r.city)?.[1];
    if (st) states.set(st, (states.get(st) ?? 0) + 1);
  }
  return { n: rows.length, niches, states };
}

/** The list in the order the answers point to (more answers first, the old order after); asleep: as it was. Pure. */
export function lookalikeOrder<T>(items: readonly T[], keyOf: (t: T) => string, counts: ReadonlyMap<string, number>, awake: boolean): T[] {
  if (!awake) return [...items];
  return items
    .map((t, i) => ({ t, i, c: counts.get(keyOf(t)) ?? 0 }))
    .sort((a, b) => b.c - a.c || a.i - b.i)
    .map((x) => x.t);
}
