import { core, out, put, type CoreExports } from '@main/native/core';
import { hash, type Friction, type Story, type Strategy } from './backtest';
import { HARD_FLAGS } from './checklist';

/**
 * The lab's backtest on the Rust core: the stories are packed into numbers once, then every strategy is
 * judged inside WebAssembly (native/s3x-core/src/pulse.rs, a line-by-line port of flatPcts). Same numbers as flatPcts —
 * core-backtest.test.ts checks it on generated coins of every kind. No core → null, and the caller uses flatPcts.
 */

const STEP_MS = 5 * 60_000;
const STORY = 16;
const CANDLE = 9;
const STRAT = 44;

const num = (x: number | null | undefined): number => (x === null || x === undefined ? NaN : x);
const flag = (b: boolean | undefined): number => (b ? 1 : 0);

/** A strategy as the core reads it (the S_* indexes of pulse.rs). An absent part is off. */
export function encodeStrategy(s: Strategy): number[] {
  const e = s.entry;
  const v = new Array<number>(STRAT).fill(0);
  v[0] = e.minAgeMin;
  v[1] = e.maxAgeMin;
  if (e.check) [v[2], v[3], v[4]] = [1, e.check.minScore, flag(e.check.noHardFlags)];
  v[5] = e.minVolUsd1h || 0;
  if (e.move) [v[6], v[7], v[8], v[9]] = [1, e.move.min, e.move.fromPct, e.move.toPct];
  if (e.mcap) [v[10], v[11], v[12]] = [1, e.mcap.from, e.mcap.to];
  if (e.liq) [v[13], v[14], v[15]] = [1, e.liq.from, e.liq.to];
  v[18] = NaN;
  v[19] = NaN;
  if (e.guard) [v[16], v[17], v[18], v[19]] = [1, e.guard.top10Max, num(e.guard.insidersMax), num(e.guard.linkedMax)];
  if (e.dip) [v[20], v[21], v[22]] = [1, e.dip.fromPct, e.dip.toPct];
  if (e.base) [v[23], v[24], v[25], v[26]] = [1, e.base.min, e.base.rangePct, e.base.ddMin];
  v[27] = e.cumVolUsd || 0;
  v[28] = flag(e.devClean);
  if (e.session) [v[29], v[30], v[31]] = [1, e.session.fromH, e.session.toH];
  v[32] = e.sol === 'up' ? 1 : e.sol === 'down' ? -1 : 0;
  v[33] = flag(e.random);
  v[34] = s.tp;
  v[35] = s.sl;
  v[36] = s.holdMin;
  v[37] = s.trail || 0;
  v[38] = s.trailArm ?? 0;
  v[39] = s.half || 0;
  v[40] = hash(s.id);
  v[42] = NaN;
  v[43] = NaN;
  if (e.crowd) [v[41], v[42], v[43]] = [1, num(e.crowd.top10Min), num(e.crowd.scoreMax)];
  return v;
}

/** The stories as numbers: each story's fields, and per candle its prices plus the liquidity and SOL's trend the story reports. */
export function packStories(stories: Story[]): { stories: Float64Array; candles: Float64Array } {
  const total = stories.reduce((n, st) => n + st.candles.length, 0);
  const S = new Float64Array(stories.length * STORY);
  const C = new Float64Array(Math.max(1, total * CANDLE));
  let at = 0;
  stories.forEach((st, i) => {
    const first = st.checks[0];
    const value = (id: string): number => num(first?.rules.find((r) => r.id === id)?.value);
    S.set(
      [
        st.id,
        st.born,
        st.coversTo,
        num(st.supply),
        at,
        st.candles.length,
        flag(!!first),
        first ? first.at : NaN,
        flag(first?.rugged),
        num(first?.score),
        flag(first?.rules.some((r) => r.state === 'bad' && HARD_FLAGS.has(r.id))),
        value('top10'),
        value('insiders'),
        value('linked'),
        flag(first?.rules.some((r) => r.id === 'devHistory' && r.state === 'bad')),
        flag(st.pulled),
      ],
      i * STORY,
    );
    for (const c of st.candles) {
      const close = c.t + STEP_MS;
      C.set([c.t, c.o, c.h, c.l, c.c, c.v, (st.liqSeen ?? st.liqAt)(close), st.liqAt(c.t), num(st.solTrend?.(close))], at * CANDLE);
      at += 1;
    }
  });
  return { stories: S, candles: C };
}

let current: CoreHistory | null = null;

/** A set of stories held by the core. The core holds one at a time: using another one loads it again. */
export class CoreHistory {
  private packed: { stories: Float64Array; candles: Float64Array } | null;
  readonly size: number;

  private constructor(
    private readonly x: CoreExports,
    stories: Story[],
  ) {
    this.packed = packStories(stories);
    this.size = stories.length;
  }

  /** null when the core is off or did not load */
  static of(stories: Story[]): CoreHistory | null {
    const x = core();
    return x ? new CoreHistory(x, stories) : null;
  }

  private ensure(): void {
    if (current === this) return;
    const p = this.packed!;
    this.x.pulse_load(put(this.x, p.stories), p.stories.length, put(this.x, p.candles), p.candles.length);
    current = this; // oxlint-disable-line typescript/no-this-alias -- remembers which history the WASM core holds
  }

  /** flatPcts on the stories [from, to) */
  flat(s: Strategy, from: number, to: number, solUsd: number, fr: Friction): number[] {
    this.ensure();
    const n = this.x.pulse_flat(put(this.x, encodeStrategy(s)), from, to, solUsd, fr.feePct, fr.haircutPct, fr.prioritySol);
    return out(this.x, n);
  }

  /** let the core forget these stories */
  release(): void {
    if (current === this) {
      this.x.pulse_clear();
      current = null;
    }
    this.packed = null;
  }
}
