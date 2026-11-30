import type { Db } from '@main/db/connection';

/**
 * The state of the world a memecoin trade is made in (30.11, Lelouch: «чем лучше мы научимся анализировать данные… и
 * тут же спохватываться и торговать»). Two things that can be checked on the history as well as live, so the lab can
 * learn whether they matter instead of us guessing: which part of the world is awake (the trading sessions, by the
 * UTC hour) and which way SOL itself went over the last hours (the tide that lifts or sinks every Solana coin).
 */

export interface Session {
  id: 'asia' | 'europe' | 'us' | 'late';
  name: string;
  /** UTC hours [fromH, toH); toH below fromH wraps past midnight */
  fromH: number;
  toH: number;
}

export const SESSIONS: Session[] = [
  { id: 'asia', name: 'Азия', fromH: 0, toH: 8 },
  { id: 'europe', name: 'Европа', fromH: 7, toH: 15 },
  { id: 'us', name: 'США', fromH: 13, toH: 21 },
  { id: 'late', name: 'ночь США', fromH: 20, toH: 2 },
];

export function inSession(ms: number, s: { fromH: number; toH: number }): boolean {
  const h = new Date(ms).getUTCHours();
  return s.fromH <= s.toH ? h >= s.fromH && h < s.toH : h >= s.fromH || h < s.toH;
}

/** the sessions open at this moment */
export const openSessions = (ms: number): Session[] => SESSIONS.filter((s) => inSession(ms, s));

/** SOL «up» or «down»: its change over the last SOL_HOURS hours beyond ±SOL_EDGE % */
export const SOL_HOURS = 6;
export const SOL_EDGE = 1;
export const SOL_WAYS = ['up', 'down'] as const;
export type SolWay = (typeof SOL_WAYS)[number];

export interface SolPoint {
  t: number;
  p: number;
}

/** the SOL price as the collector saw it (every 15 minutes since the start) */
export function loadSolSeries(db: Db): SolPoint[] {
  try {
    return (db.prepare('SELECT at, sol_usd FROM pulse_macro WHERE sol_usd > 0 ORDER BY at').all() as { at: string; sol_usd: number }[]).map((r) => ({ t: Date.parse(r.at), p: r.sol_usd }));
  } catch {
    return [];
  }
}

/** the last point at or before t, if it is no older than `within` */
function at(series: SolPoint[], t: number, within: number): number | null {
  let lo = 0;
  let hi = series.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid]!.t <= t) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best >= 0 && t - series[best]!.t <= within ? series[best]!.p : null;
}

/** SOL's change over the hours before t, %; null when the collector has no price near either end */
export function solTrendAt(series: SolPoint[], t: number, hours = SOL_HOURS): number | null {
  const now = at(series, t, 45 * 60_000);
  const then = at(series, t - hours * 3_600_000, 60 * 60_000);
  return now === null || then === null ? null : (now / then - 1) * 100;
}

export function solFits(way: SolWay, trend: number | null): boolean {
  if (trend === null) return false;
  return way === 'up' ? trend >= SOL_EDGE : trend <= -SOL_EDGE;
}
