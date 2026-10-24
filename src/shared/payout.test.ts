import { describe, expect, it } from 'vitest';
import { usemePayout } from './payout';

describe('usemePayout', () => {
  it('matches what Useme showed for 1100 PLN', () => {
    expect(usemePayout(1100)).toEqual({ commission: 107.8, gross: 992.2, tax: 60, net: 932.2 });
  });

  it('is about 85% of the price', () => {
    const { net } = usemePayout(1400);
    expect(net).toBeGreaterThan(1180);
    expect(net).toBeLessThan(1195);
  });
});
