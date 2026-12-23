import { afterEach, describe, expect, it } from 'vitest';
import { computeUse, core, resetComputeUse } from '@main/native/core';
import { mulberry32 } from './backtest';
import { resetCryptoCore, simulateCore } from './crypto-core';
import { alignFunding, toSeries, type Candle, type Series } from './crypto-data';
import { crossC, mutateC, randomCGenome, type CGenome } from './crypto-genome';
import { judgeC, marketTwin, simulate, simulateTs, twinMean } from './crypto-sim';

const HOUR = 3_600_000;

/** Pairs of every kind: trends up and down, calm bases that squeeze, spikes and crashes, flat hours; some with funding. */
function market(pairs: string[], hours: number, seed: number): Series[] {
  const r = mulberry32(seed);
  return pairs.map((pair, n) => {
    const start = Date.UTC(2025, 0, 1) + (n % 3) * HOUR;
    let p = 10 + r() * 1000;
    let regime = 0;
    const cs: Candle[] = [];
    for (let i = 0; i < hours; i++) {
      if (r() < 0.01) regime = Math.floor(r() * 4);
      const drift = regime === 0 ? (r() - 0.5) * 0.02 : regime === 1 ? (r() - 0.45) * 0.03 : regime === 2 ? (r() - 0.55) * 0.03 : (r() - 0.5) * 0.002;
      const shock = r() < 0.004 ? (r() < 0.5 ? -0.15 : 0.18) : 0;
      const o = p;
      p = Math.max(0.0001, p * (1 + drift + shock));
      const flat = r() < 0.02;
      const h = flat ? o : Math.max(o, p) * (1 + r() * 0.01);
      const l = flat ? o : Math.min(o, p) * (1 - r() * 0.01);
      cs.push({ t: start + i * HOUR, o, h, l, c: flat ? o : p, v: r() < 0.05 ? 0 : r() * 1e6 * (r() < 0.03 ? 6 : 1) });
    }
    const s = toSeries(pair, cs);
    if (n % 2 === 0) {
      const f = Array.from({ length: Math.floor(hours / 8) }, (_, k) => ({ t: start + k * 8 * HOUR + (r() < 0.1 ? 30 * HOUR : 0), rate: (r() - 0.4) * 0.08 }))
        .filter((x, k, xs) => k === 0 || x.t > xs[k - 1]!.t);
      s.fund = alignFunding(s.t, f);
    }
    return s;
  });
}

function genomes(n: number, seed: number): CGenome[] {
  const r = mulberry32(seed);
  const out: CGenome[] = [];
  while (out.length < n) {
    const roll = r();
    const g = out.length >= 2 && roll < 0.2 ? crossC(out[Math.floor(r() * out.length)]!, out[Math.floor(r() * out.length)]!) : out.length && roll < 0.5 ? mutateC(out[Math.floor(r() * out.length)]!, r) : randomCGenome(r);
    out.push(g);
  }
  return out;
}

afterEach(() => {
  resetCryptoCore();
  resetComputeUse();
});

describe('the crypto simulator on the Rust core', () => {
  it('the core is there and knows the simulator', () => {
    expect(core()?.crypto_sim).toBeTypeOf('function');
  });

  it('plays every strategy to the very same trades as the TypeScript twin', () => {
    const all = market(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'DOGEUSDT', 'XRPUSDT'], 2_400, 11);
    const gs = genomes(400, 5);
    const fams = new Set<string>();
    let trades = 0;
    for (const g of gs) {
      const ts = simulateTs(g, all);
      const rs = simulateCore(g, all);
      expect(rs).toEqual(ts);
      trades += ts.length;
      if (ts.length) fams.add(g.fam);
    }
    // the test means something only when every family traded
    expect(fams.size).toBe(6);
    expect(trades).toBeGreaterThan(2_000);
  });

  it('from a moment on (the forward trades), and without BTC (its filter then lets all through)', () => {
    const all = market(['ETHUSDT', 'SOLUSDT', 'ADAUSDT'], 1_200, 3);
    for (const g of genomes(150, 9)) {
      const from = all[0]!.t[700]!;
      expect(simulateCore(g, all, from)).toEqual(simulateTs(g, all, from));
    }
  });

  it('the market twin (any hour, the same side and exits, no filter) plays the same on the core and is the yardstick (23.12)', () => {
    const all = market(['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], 1_500, 31);
    let traded = 0;
    for (const g of genomes(60, 13)) {
      const tw = marketTwin(g);
      expect(tw).toMatchObject({ fam: 'any', side: g.side, tp: g.tp, sl: g.sl, hold: g.hold, btc: 0, vol: 0, session: -1 });
      const ts = simulateTs(tw, all);
      expect(simulateCore(tw, all)).toEqual(ts);
      traded += ts.length;
      // one twin per side and exits: the mean is the same whichever strategy asks
      const closed = ts.filter((x) => x.ret !== null);
      const mean = closed.length ? Math.round((closed.reduce((a, x) => a + x.ret!, 0) / closed.length) * 100) / 100 : null;
      expect(twinMean(g, all)).toBe(mean);
      expect(twinMean({ ...g, fam: 'trend', a: 8, b: 26, btc: 1 }, all)).toBe(mean);
    }
    // the twin is flat only between its own trades: it trades far more than any signal
    expect(traded).toBeGreaterThan(60 * 20);
    // a strategy let in has beaten its twin on the newer 30 %
    for (const g of genomes(300, 17)) {
      const j = judgeC(g, all);
      if (j.passes) expect(j.oos.mean!).toBeGreaterThan(j.oosTwin ?? 0);
    }
  });

  it('new series (a new candle) are loaded again; the lab counts its work on the core', () => {
    const a = market(['BTCUSDT', 'ETHUSDT'], 800, 21);
    const b = market(['BTCUSDT', 'ETHUSDT'], 900, 22);
    const g = genomes(300, 2).find((x) => simulateTs(x, a).length > 0 && simulateTs(x, b).length > 0)!;
    expect(g).toBeDefined();
    expect(simulate(g, a)).toEqual(simulateTs(g, a));
    expect(simulate(g, b)).toEqual(simulateTs(g, b));
    expect(judgeC(g, b)).toEqual(judgeC(g, b));
    expect(computeUse().find((u) => u.task === 'крипто-лаборатория')).toMatchObject({ ts: 0 });
  });
});
