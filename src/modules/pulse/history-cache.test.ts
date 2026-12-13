import { describe, expect, it } from 'vitest';
import { nearestLiq } from './backtest';

describe('nearestLiq', () => {
  const pts = [
    { t: 10, v: 1 },
    { t: 20, v: 2 },
    { t: 40, v: 4 },
  ];
  it('takes the nearest point in time, the earlier one on a tie', () => {
    expect(nearestLiq(pts, 0, 9)).toBe(1);
    expect(nearestLiq(pts, 14, 9)).toBe(1);
    expect(nearestLiq(pts, 15, 9)).toBe(1);
    expect(nearestLiq(pts, 16, 9)).toBe(2);
    expect(nearestLiq(pts, 30, 9)).toBe(2);
    expect(nearestLiq(pts, 99, 9)).toBe(4);
  });
  it('falls back without points', () => {
    expect(nearestLiq([], 5, 9)).toBe(9);
  });
});
