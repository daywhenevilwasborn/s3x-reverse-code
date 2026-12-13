import { describe, expect, it } from 'vitest';
import { crowdHolds, exitOf, type Story, type Strategy } from './backtest';
import { fateOf, reservesOf } from './fate';

const STEP = 5 * 60_000;

describe('a coin’s fate: was its pool drained (2026-12-13)', () => {
  it('reads the pool’s own reserve a day later by the learning trades’ rule; a pool not in the answer is unknown', () => {
    expect(fateOf(undefined, 40_000)).toEqual({ fate: 'gone', liq: null });
    expect(fateOf(300, null).fate).toBe('pulled');
    expect(fateOf(1_500, 40_000).fate).toBe('pulled'); // under 5 % of the 40k it had
    expect(fateOf(2_500, 40_000)).toEqual({ fate: 'alive', liq: 2_500 });
    const r = reservesOf({ data: [{ attributes: { address: 'a', reserve_in_usd: '3894.0045' } }, { attributes: { address: 'b', reserve_in_usd: null } }] });
    expect([...r]).toEqual([['a', 3894.0045]]);
    expect(reservesOf({ errors: [] }).size).toBe(0);
  });

  it('a drained coin sells for nothing when the trading stopped with the position open; a clean exit before stays as it was', () => {
    const born = Date.UTC(2026, 11, 1);
    // flat, then the candles end (the liquidity was pulled: no trade, no candle)
    const candles = Array.from({ length: 12 }, (_, k) => ({ t: born + k * STEP, o: 1, h: 1.05, l: 0.97, c: 1, v: 1_000 }));
    const st = (pulled: boolean): Story => ({ id: 1, symbol: 'X', born, coversTo: born + 24 * 3_600_000, candles, supply: 1e9, checks: [], liqAt: () => 20_000, pulled });
    const hold = { id: 's', name: 's', about: '', entry: { minAgeMin: 0, maxAgeMin: 600 }, tp: 30, sl: 100, holdMin: 240 } as Strategy;
    expect(exitOf(hold, st(false), 2).mult).toBeCloseTo(0.5); // «торги затихли»: half the last price
    expect(exitOf(hold, st(true), 2)).toMatchObject({ mult: 0, reason: 'слив пула' });
    // the take came while the pool still traded: the drain later does not touch it
    const quick = { ...hold, tp: 4 } as Strategy;
    expect(exitOf(quick, st(true), 2)).toMatchObject({ reason: 'тейк' });
  });

  it('asks that the holders are not smeared: top 10 at least, the check’s score at most, unknown does not pass', () => {
    const chk = (score: number | null, top10: number | null) => ({ score, rules: [{ id: 'top10', value: top10 }] });
    expect(crowdHolds({ top10Min: 20 }, chk(90, 25))).toBe(true);
    expect(crowdHolds({ top10Min: 20 }, chk(90, 12))).toBe(false);
    expect(crowdHolds({ top10Min: 20 }, chk(90, null))).toBe(false);
    expect(crowdHolds({ scoreMax: 84 }, chk(84, null))).toBe(true);
    expect(crowdHolds({ scoreMax: 84 }, chk(90, 40))).toBe(false);
    expect(crowdHolds({ scoreMax: 84 }, chk(null, 40))).toBe(false);
    expect(crowdHolds({ top10Min: 15, scoreMax: 84 }, null)).toBe(false);
  });
});
