import type { AppContext } from '@main/core/context';
import type { Db } from '@main/db/connection';

/**
 * The market's alarm, in steps (the mechanic «Ступени тревоги»). Memecoins fall hardest when the whole market falls:
 * the demo account takes smaller steps when SOL or the whole market drops, and none when it crashes. Read from the
 * macro rows Pulse already keeps (SOL price, total market cap change, fear and greed); without them the market is
 * calm. Pure but for the read; the step changes are written to the activity log once.
 */
export const STRESS = {
  /** SOL's fall over 24 h, %, for each step */
  solTense: -8,
  solPanic: -15,
  /** the whole market's cap change over 24 h, % */
  capTense: -5,
  capPanic: -10,
  /** fear and greed at or under this is tense */
  fearTense: 20,
} as const;

export type StressStep = 'calm' | 'tense' | 'panic';
export const STEP_SIZE: Record<StressStep, number> = { calm: 1, tense: 0.5, panic: 0 };

export interface StressRead {
  solChg: number | null;
  capChg: number | null;
  fear: number | null;
}

/** The step of the market. Pure. */
export function stressStep(r: StressRead): StressStep {
  if ((r.solChg !== null && r.solChg <= STRESS.solPanic) || (r.capChg !== null && r.capChg <= STRESS.capPanic)) return 'panic';
  if ((r.solChg !== null && r.solChg <= STRESS.solTense) || (r.capChg !== null && r.capChg <= STRESS.capTense) || (r.fear !== null && r.fear <= STRESS.fearTense)) return 'tense';
  return 'calm';
}

/** The latest macro row and SOL's change against the row nearest 24 h before it. */
export function stressRead(db: Db): StressRead {
  const last = db.prepare('SELECT at, sol_usd, cap_chg_24h, fear_greed FROM pulse_macro ORDER BY at DESC LIMIT 1').get() as
    | { at: string; sol_usd: number | null; cap_chg_24h: number | null; fear_greed: number | null }
    | undefined;
  if (!last) return { solChg: null, capChg: null, fear: null };
  const dayBefore = new Date(Date.parse(last.at) - 86_400_000).toISOString();
  const then = db.prepare('SELECT sol_usd FROM pulse_macro WHERE at <= ? AND sol_usd IS NOT NULL ORDER BY at DESC LIMIT 1').get(dayBefore) as { sol_usd: number } | undefined;
  const solChg = last.sol_usd && then?.sol_usd ? Math.round(((last.sol_usd - then.sol_usd) / then.sol_usd) * 1000) / 10 : null;
  return { solChg, capChg: last.cap_chg_24h, fear: last.fear_greed };
}

/** The step now and the share of the usual size the demo account may take; off: calm. */
export function stressGate(ctx: AppContext): { step: StressStep; size: number } {
  if (!ctx.settings.get().reverse.mechanics.stressSteps) return { step: 'calm', size: 1 };
  const r = stressRead(ctx.db);
  const step = stressStep(r);
  const was = ctx.state.get('pulse.stress') ?? 'calm';
  if (was !== step) {
    ctx.activity.add('pulse', 'pulse.stress', { step, sol: r.solChg ?? '—', cap: r.capChg ?? '—', fear: r.fear ?? '—' });
    ctx.state.set('pulse.stress', step);
  }
  return { step, size: STEP_SIZE[step] };
}
