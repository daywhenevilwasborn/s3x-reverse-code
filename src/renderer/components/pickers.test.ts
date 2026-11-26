import { describe, expect, it } from 'vitest';
import { dayKey, monthGrid, timeSteps } from './pickers';

describe('pickers', () => {
  it('lays a month out Monday first in six full weeks', () => {
    const days = monthGrid(new Date(2026, 10, 1)); // November 2026 starts on a Sunday
    expect(days).toHaveLength(42);
    expect(dayKey(days[0]!)).toBe('2026-10-26');
    expect(days[0]!.getDay()).toBe(1);
    expect(dayKey(days[6]!)).toBe('2026-11-01');
    expect(dayKey(days[41]!)).toBe('2026-12-06');
  });
  it('offers the times of day in steps and keeps a time off the grid in its place', () => {
    const t = timeSteps(15);
    expect(t).toHaveLength(96);
    expect(t[0]).toBe('00:00');
    expect(t[95]).toBe('23:45');
    const odd = timeSteps(15, '09:20');
    expect(odd).toHaveLength(97);
    expect(odd.indexOf('09:20')).toBe(odd.indexOf('09:15') + 1);
  });
});
