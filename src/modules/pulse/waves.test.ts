import { describe, expect, it } from 'vitest';
import { baseHolds, exitOf, mulberry32, signalOf, type Story, type Strategy } from './backtest';
import { cross, mutate, P, randomGenome, toStrategy, type Genome } from './lab';
import { liveSignal, type LiveCoin } from './live';
import { shadowExit, shadowHalf } from './shadow';
import type { Candle } from './sources';

/**
 * 05.12, six TikToks of Lelouch on memecoins: «вторая волна» (wait for the dump to end and the coin to stand), the volume
 * since the launch as the stand-in for Axiom's «global fees paid», and «половина на +X%» with the rest's stop at the entry.
 */

const T0 = Date.parse('2026-12-05T10:00:00Z');
const STEP = 5 * 60_000;
function path(closes: number[], vol = 5_000, spread = 0.01): Candle[] {
  let prev = closes[0]!;
  return closes.map((c, i) => {
    const o = i ? prev : c;
    prev = c;
    return { t: T0 + i * STEP, o, h: Math.max(o, c) * (1 + spread), l: Math.min(o, c) * (1 - spread), c, v: vol };
  });
}
const story = (candles: Candle[]): Story => ({ id: 1, symbol: 'S', born: T0, coversTo: T0 + 24 * 3_600_000, candles, supply: 1e9, checks: [], liqAt: () => 50_000 });
const strat = (over: Omit<Partial<Strategy>, 'entry'> & { entry?: Partial<Strategy['entry']> }): Strategy => ({
  id: 'x',
  name: 'x',
  about: 'x',
  tp: 100_000,
  sl: 30,
  holdMin: 600,
  ...over,
  entry: { minAgeMin: 0, maxAgeMin: 1_000, ...over.entry },
});

describe('the second wave', () => {
  // a pump to 3, a dump to 1, then an hour standing at 1 ± 2 %, then a second leg up
  const pump = [1, 1.5, 2.2, 3, 2.4, 1.6, 1.1, 1];
  const stand = Array.from({ length: 12 }, (_, i) => (i % 2 ? 1.02 : 0.99));
  const leg = [1.2, 1.5, 1.9, 2.4, 2.6, 2.5];
  const cs = path([...pump, ...stand, ...leg]);

  it('waits for the dump to be over and the coin to stand, not the start or the falling knife', () => {
    const s = strat({ entry: { base: { min: 30, rangePct: 10, ddMin: 50 } } });
    const k = signalOf(s, story(cs))!;
    // not in the pump, not while it falls: inside the quiet hour, once 30 minutes of it are behind
    expect(k).toBeGreaterThanOrEqual(pump.length + 5);
    expect(k).toBeLessThan(pump.length + stand.length);
    // a coin that never fell far enough from its peak has no second wave
    expect(signalOf(strat({ entry: { base: { min: 30, rangePct: 10, ddMin: 80 } } }), story(cs))).toBeNull();
    // a coin that keeps swinging is not standing
    const swing = path([...pump, ...Array.from({ length: 12 }, (_, i) => (i % 2 ? 1.3 : 0.9)), ...leg]);
    expect(signalOf(s, story(swing))).toBeNull();
  });

  it('needs three candles in the window: silence is not a base', () => {
    const peak = 3;
    expect(baseHolds({ min: 30, rangePct: 10, ddMin: 50 }, cs, pump.length + 1, peak)).toBe(false);
    expect(baseHolds({ min: 30, rangePct: 10, ddMin: 50 }, cs, pump.length + 6, peak)).toBe(true);
  });

  it('the live twin asks the same: far from the peak, quiet for the window, enough prices', () => {
    const s = strat({ entry: { base: { min: 30, rangePct: 15, ddMin: 50 } } });
    const coin = (fromPeak: number | null, range: { pct: number; n: number } | null): LiveCoin => ({
      id: 1,
      symbol: 'S',
      ageMin: 90,
      volH1: 10_000,
      mcapUsd: 30_000,
      score: 80,
      rules: [],
      checked: true,
      rugged: false,
      move: () => 0,
      fromPeak: () => fromPeak,
      range: () => range,
    });
    expect(liveSignal(s, coin(60, { pct: 8, n: 7 }))).toBeNull();
    expect(liveSignal(s, coin(30, { pct: 8, n: 7 }))).toMatch(/слива ещё не было/);
    expect(liveSignal(s, coin(60, { pct: 40, n: 7 }))).toMatch(/не успокоилась/);
    expect(liveSignal(s, coin(60, { pct: 3, n: 2 }))).toMatch(/мало цен/);
    expect(liveSignal(s, coin(null, null))).toMatch(/пик цены неизвестен/);
  });
});

describe('the volume since the launch (≈ the fees all traders paid)', () => {
  it('enters only once the coin has traded enough since its launch, here and live', () => {
    const cs = path(Array.from({ length: 20 }, () => 1), 2_000);
    // $2k a candle: $10k after the 5th candle
    expect(signalOf(strat({ entry: { cumVolUsd: 10_000 } }), story(cs))).toBe(4);
    expect(signalOf(strat({ entry: { cumVolUsd: 1_000_000 } }), story(cs))).toBeNull();
    const live = { id: 1, symbol: 'S', ageMin: 60, volH1: 5_000, mcapUsd: 30_000, score: 80, rules: [], checked: true, rugged: false, move: () => 0 } satisfies LiveCoin;
    expect(liveSignal(strat({ entry: { cumVolUsd: 25_000 } }), { ...live, cumVolUsd: 30_000 })).toBeNull();
    expect(liveSignal(strat({ entry: { cumVolUsd: 25_000 } }), { ...live, cumVolUsd: 12_000 })).toMatch(/объём с запуска/);
  });
});

describe('half at +X%, the rest at the entry', () => {
  it('sells half on the way up and lets the rest run; the rest cannot turn into a loss', () => {
    // up to ×2.5, then back under the entry
    const cs = path([1, 1.3, 1.7, 2.1, 2.5, 2, 1.4, 0.9, 0.7]);
    const s = strat({ half: 100, sl: 30 });
    const x = exitOf(s, story(cs), 1);
    // the half at ×2 of the entry (1), the rest stopped at the entry: (2 + 1) / 2
    expect(x.reason).toMatch(/½ на \+100% · безубыток/);
    expect(x.mult).toBeCloseTo(1.5, 1);
    // without the half the same trade ends at the stop
    const y = exitOf(strat({ sl: 30 }), story(cs), 1);
    expect(y.reason).toBe('стоп');
    expect(y.mult).toBeLessThan(1);
    // a take below the half: the take ends it all, the half never comes
    const z = exitOf(strat({ half: 100, tp: 50 }), story(cs), 1);
    expect(z.reason).toBe('тейк');
  });

  it('the learning trades do the same, a minute at a time', () => {
    const t = { tp: 100_000, sl: 30, trail: null, trailArm: null, holdUntil: T0 + 3_600_000, best: 2.2, last: 2.2, half: 100, halfMult: null as number | null };
    expect(shadowHalf({ half: 100, halfMult: null, tp: 100_000 }, 2.2, false)).toBe(2);
    expect(shadowHalf({ half: 100, halfMult: null, tp: 100_000 }, 1.5, false)).toBeNull();
    expect(shadowHalf({ half: 100, halfMult: 2, tp: 100_000 }, 2.5, false)).toBeNull();
    expect(shadowHalf({ half: 100, halfMult: null, tp: 80 }, 2.5, false)).toBeNull();
    // before the half: the usual stop
    expect(shadowExit(t, 0.6, T0, false, false)).toEqual({ mult: 0.6, reason: 'стоп' });
    // after it: the rest stops at the entry, and the result is half of each
    t.halfMult = 2;
    expect(shadowExit(t, 0.98, T0, false, false)).toEqual({ mult: 0.5 * 2 + 0.5 * 0.98, reason: '½ на +100% · безубыток' });
    // a rug after the half takes only the rest
    expect(shadowExit(t, 2, T0, false, true)).toEqual({ mult: 1, reason: '½ на +100% · обвал (rug)' });
    expect(shadowExit(t, 3, T0 + 3_600_000, false, false)).toEqual({ mult: 2.5, reason: '½ на +100% · время' });
  });
});

describe('the new genes in the search', () => {
  it('stay in range, keep one entry at a time, and a half always below the take', () => {
    const rnd = mulberry32(7);
    let wave = 0,
      cum = 0,
      half = 0;
    const check = (g: Genome) => {
      if (g.base !== undefined) {
        wave++;
        expect(g.base).toBeLessThan(P.base.length);
        expect(g.move).toBeNull();
        expect(g.dip).toBeNull();
      }
      if (g.cum !== undefined) {
        cum++;
        expect(g.cum).toBeLessThan(P.cum.length);
      }
      const s = toStrategy(g);
      if (s.half) {
        half++;
        expect(s.half).toBeLessThan(s.tp);
        expect(s.about).toContain(`половина на +${s.half}%`);
      }
      if (s.entry.base) expect(s.name).toMatch(/^Вторая волна/);
      if (s.entry.cumVolUsd) expect(s.about).toMatch(/объём с запуска/);
    };
    for (let i = 0; i < 600; i++) {
      const g = randomGenome(rnd);
      const m = mutate(g, rnd);
      for (const x of [g, m, cross(g, m), cross(m, g)]) check(x);
    }
    // the search does try them
    expect(wave).toBeGreaterThan(20);
    expect(cum).toBeGreaterThan(20);
    expect(half).toBeGreaterThan(20);
  });

  it('the strategies found before keep their ids', () => {
    const g: Genome = { age: 2, vol: 1, move: [1, 2, 0], dip: null, mcap: null, score: null, tp: 3, sl: 2, hold: 2, trail: 0, arm: 0 };
    expect(toStrategy(g).id).toBe(toStrategy({ ...g }).id);
    expect(toStrategy({ ...g, half: 0 }).id).not.toBe(toStrategy(g).id);
  });
});
