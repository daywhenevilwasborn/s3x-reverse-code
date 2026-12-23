import { describe, expect, it } from 'vitest';
import { liqAsOf } from './backtest';

describe('liqAsOf', () => {
  const pts = [
    { t: 10, v: 1 },
    { t: 20, v: 2 },
    { t: 40, v: 4 },
  ];
  it('takes the last point at or before the moment, never a later one (23.12: a later snapshot knew the rug)', () => {
    expect(liqAsOf(pts, 0, 9)).toBe(9);
    expect(liqAsOf(pts, 10, 9)).toBe(1);
    expect(liqAsOf(pts, 19, 9)).toBe(1);
    expect(liqAsOf(pts, 20, 9)).toBe(2);
    expect(liqAsOf(pts, 39, 9)).toBe(2);
    expect(liqAsOf(pts, 99, 9)).toBe(4);
  });
  it('falls back without points', () => {
    expect(liqAsOf([], 5, 9)).toBe(9);
  });
});
