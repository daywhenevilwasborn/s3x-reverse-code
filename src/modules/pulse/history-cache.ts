import { Breather } from '@main/core/breathe';
import type { Db } from '@main/db/connection';
import { loadStoriesSoft, reportSteps, type BacktestReport, type Friction, type Story } from './backtest';
import { CoreHistory } from './core-backtest';

/**
 * One copy of the coins' history for the replay and the lab (13.12, the speedometer: the hourly replay loaded the whole
 * history and the lab's look back loaded it again a moment later, each time ~0.4 s of a frozen REVERSE). The stories are
 * sorted by launch; the core holds the same stories in the same order, so a part is a range [from, to).
 */
export interface SharedHistory {
  at: number;
  stories: Story[];
  core: CoreHistory | null;
}

const held = new WeakMap<Db, SharedHistory>();
const loading = new WeakMap<Db, Promise<SharedHistory>>();

/** the history, loaded again when it is older than `maxAgeMs` (0 = always fresh) */
export async function sharedHistory(db: Db, now: number, maxAgeMs: number, air: Breather = new Breather()): Promise<SharedHistory> {
  const had = held.get(db);
  if (had && now - had.at < maxAgeMs) return had;
  const busy = loading.get(db);
  if (busy) return busy;
  const job = (async () => {
    const stories = (await loadStoriesSoft(db, air)).sort((a, b) => a.born - b.born);
    await air.breathe();
    const core = CoreHistory.of(stories);
    const old = held.get(db);
    if (old && old.core !== core) old.core?.release();
    const h: SharedHistory = { at: now, stories, core };
    held.set(db, h);
    return h;
  })();
  loading.set(db, job);
  try {
    return await job;
  } finally {
    loading.delete(db);
  }
}

/** forget the held history (tests, or after the history changed a lot) */
export function forgetHistory(db: Db): void {
  held.get(db)?.core?.release();
  held.delete(db);
}

/** The hourly replay on a fresh history, with turns for the event loop and the idea's numbers on the core. */
export async function runBacktestsSoft(db: Db, o: { now: Date; solUsd: number | null; fr: Friction; startSol?: number }): Promise<BacktestReport> {
  const air = new Breather();
  const h = await sharedHistory(db, o.now.getTime(), 0, air);
  const core = h.core;
  const g = reportSteps(db, h.stories, o, core ? (s, from, to, solUsd) => core.flat(s, from, to, solUsd, o.fr) : undefined);
  for (let r = g.next(); ; r = g.next()) {
    if (r.done) return r.value;
    await air.breathe();
  }
}
