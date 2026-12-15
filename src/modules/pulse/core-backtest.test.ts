import { describe, expect, it } from 'vitest';
import { flatPcts, mulberry32, STRATEGIES, VARIANTS, type Story } from './backtest';
import { CoreHistory, encodeStrategy } from './core-backtest';
import { randomGenome, toStrategy } from './lab-genome';
import type { RuleResult } from './checklist';

const STEP = 5 * 60_000;

/** Coins of every kind: pumps, dumps, rugs, flat bases, silences, with and without checks, supply, liquidity and SOL. */
function coins(n: number, seed: number): Story[] {
  const r = mulberry32(seed);
  const out: Story[] = [];
  for (let i = 0; i < n; i++) {
    const born = Date.UTC(2026, 10, 1) + Math.floor(r() * 30 * 24) * 3_600_000 + Math.floor(r() * 12) * STEP;
    const len = 2 + Math.floor(r() * 140);
    let p = 0.00001 * (1 + r() * 50);
    let t = born;
    const candles = [];
    for (let k = 0; k < len; k++) {
      const drift = r() < 0.03 ? -0.85 : r() < 0.05 ? 1.5 : (r() - 0.48) * 0.3;
      const o = p;
      p = Math.max(1e-9, p * (1 + drift));
      const h = Math.max(o, p) * (1 + r() * 0.2);
      const l = Math.min(o, p) * (1 - r() * 0.2);
      candles.push({ t, o, h, l, c: p, v: r() < 0.1 ? 0 : r() * 20_000 });
      t += r() < 0.06 ? STEP * (1 + Math.floor(r() * 12)) : STEP;
    }
    const rules: RuleResult[] = [
      { id: 'top10', value: r() < 0.2 ? null : r() * 60, state: r() < 0.3 ? 'bad' : 'ok' },
      { id: 'insiders', value: r() < 0.3 ? null : r() * 30, state: 'ok' },
      { id: 'linked', value: r() * 20, state: r() < 0.1 ? 'bad' : 'ok' },
      { id: 'devHistory', value: null, state: r() < 0.2 ? 'bad' : 'ok' },
    ] as RuleResult[];
    const hasCheck = r() < 0.8;
    const points = Array.from({ length: Math.floor(r() * 6) }, () => ({ t: born + r() * len * STEP, v: 1_000 + r() * 150_000 }));
    const fallback = 20_000;
    out.push({
      id: 1000 + i,
      symbol: `C${i}`,
      born,
      coversTo: born + (r() < 0.5 ? len * STEP + 3_600_000 * r() * 10 : (len * STEP) / 2),
      candles,
      supply: r() < 0.15 ? null : 1e9,
      pulled: r() < 0.25,
      checks: hasCheck ? [{ at: born + Math.floor(r() * 20) * 60_000, score: r() < 0.1 ? null : Math.floor(r() * 100), rules, rugged: r() < 0.08 }] : [],
      liqAt: (x: number) => {
        let best: { d: number; v: number } | null = null;
        for (const pt of points) {
          const d = Math.abs(pt.t - x);
          if (!best || d < best.d) best = { d, v: pt.v };
        }
        return best ? best.v : fallback;
      },
      solTrend: r() < 0.2 ? undefined : (x: number) => (Math.floor(x / 3_600_000) % 7 === 0 ? null : Math.sin(x / 7_200_000) * 4),
    });
  }
  return out;
}

describe('the pulse lab on the Rust core (2026-12-13)', () => {
  const fr = { feePct: 1, haircutPct: 1.5, prioritySol: 0.0001 };

  it.skipIf(process.env.S3X_CORE === 'off')('gives the very same % per trade as flatPcts, for every hand-written strategy, every variant and 300 random genomes', () => {
    const stories = coins(900, 7);
    const h = CoreHistory.of(stories);
    expect(h).not.toBeNull();
    const rnd = mulberry32(42);
    const all = [...STRATEGIES, ...VARIANTS, ...Array.from({ length: 300 }, () => toStrategy(randomGenome(rnd)))];
    let trades = 0;
    for (const s of all) {
      const ts = flatPcts(s, stories, 140, fr);
      const rs = h!.flat(s, 0, stories.length, 140, fr);
      expect(rs, s.id).toEqual(ts);
      trades += ts.length;
    }
    expect(trades).toBeGreaterThan(2_000); // the coins really trade: the comparison is not of empty lists
  });

  it.skipIf(process.env.S3X_CORE === 'off')('judges a range of the stories, and two histories take turns in the one core', () => {
    const a = coins(200, 1);
    const b = coins(150, 2);
    const ha = CoreHistory.of(a)!;
    const hb = CoreHistory.of(b)!;
    const s = STRATEGIES.find((x) => x.id === 'random')!;
    expect(ha.flat(s, 50, 120, 140, fr)).toEqual(flatPcts(s, a.slice(50, 120), 140, fr));
    expect(hb.flat(s, 0, 150, 140, fr)).toEqual(flatPcts(s, b, 140, fr));
    expect(ha.flat(s, 0, 200, 140, fr)).toEqual(flatPcts(s, a, 140, fr));
    ha.release();
    hb.release();
  });

  it('packs a strategy into the core’s 41 numbers, absent parts off', () => {
    const v = encodeStrategy(STRATEGIES[0]!);
    expect(v).toHaveLength(44);
    expect(v.slice(0, 2)).toEqual([STRATEGIES[0]!.entry.minAgeMin, STRATEGIES[0]!.entry.maxAgeMin]);
  });
});
