import type { HabitatReplay } from './contract';

export type Outcome = 'useful' | 'empty' | 'failed';
type Event = HabitatReplay['events'][number];

/** a unit stays lit this long after its task ended (time of the rewound week, not of the clock on the wall) */
export const LIT_MS = 75 * 60_000;
export const BINS = 84;

export interface WeekBin {
  useful: number;
  empty: number;
  failed: number;
  /** the system wrote something about itself in this stretch */
  system: boolean;
}

/** The week in 84 stretches of two hours. */
export function weekBins(r: HabitatReplay): WeekBin[] {
  const from = Date.parse(r.from),
    span = Date.parse(r.to) - from;
  const bins = Array.from({ length: BINS }, (): WeekBin => ({ useful: 0, empty: 0, failed: 0, system: false }));
  for (const e of r.events) {
    const b = bins[Math.min(BINS - 1, Math.max(0, Math.floor(((Date.parse(e.at) - from) / span) * BINS)))]!;
    if (e.outcome) b[e.outcome] += 1;
    else b.system = true;
  }
  return bins;
}

/** Who had just finished at that moment, and the last thing that happened by then. */
export function momentOf(events: readonly Event[], at: number): { lit: Map<number, Outcome>; last: Event | null } {
  const lit = new Map<number, Outcome>();
  let last: Event | null = null;
  for (const e of events) {
    const t = Date.parse(e.at);
    if (t > at) break;
    last = e;
    if (e.unit !== null && e.outcome && at - t <= LIT_MS) lit.set(e.unit, e.outcome);
  }
  return { lit, last };
}

/**
 * The night's summary as rows: it is written as one long line («за неделю: уроков 3, принято 1; архив: находок 41»),
 * and nobody reads a wall. A part with a colon is a row with its name; one that only goes on about the row before it
 * (the map's «хуже …») joins that row.
 */
export function sleepRows(lines: readonly string[]): { name: string | null; text: string }[] {
  const rows: { name: string | null; text: string }[] = [];
  for (const line of lines)
    for (const part of line.split('; ').map((p) => p.trim())) {
      if (!part) continue;
      const m = /^([^:]{3,40}): (.+)$/s.exec(part);
      if (m) rows.push({ name: m[1]!, text: m[2]! });
      else if (rows.length && /^(хуже|без заметных перемен)/.test(part)) rows[rows.length - 1]!.text += `; ${part}`;
      else rows.push({ name: null, text: part });
    }
  return rows;
}
