import { describe, expect, it } from 'vitest';
import { addDays, addMonths, chargeFrom, chargesBetween, monthBounds, nextCharge, ratesFromNbp, toUsd, type Schedule } from './calc';

const google: Schedule = { amountCents: 600, period: 'month', startOn: '2026-11-03', priceChangeOn: '2027-01-03', afterCents: 2399, endOn: null };

describe('money calc', () => {
  it('adds months with the day clamped to the month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-11-19', 2)).toBe('2027-01-19');
    expect(addMonths('2026-12-03', -1)).toBe('2026-11-03');
  });

  it('an intro price changes on its day', () => {
    expect(chargesBetween(google, '2026-11-01', '2027-02-28')).toEqual([
      { on: '2026-11-03', cents: 600 },
      { on: '2026-12-03', cents: 600 },
      { on: '2027-01-03', cents: 2399 },
      { on: '2027-02-03', cents: 2399 },
    ]);
  });

  it('a one-off is charged once, a cancelled item stops', () => {
    const once: Schedule = { ...google, period: 'once', priceChangeOn: null, afterCents: null };
    expect(chargesBetween(once, '2026-01-01', '2030-01-01')).toHaveLength(1);
    expect(chargesBetween({ ...google, endOn: '2026-12-10' }, '2026-11-01', '2027-06-01')).toHaveLength(2);
    expect(nextCharge(google, '2026-11-04')).toEqual({ on: '2026-12-03', cents: 600 });
  });

  it('converts through NBP rates', () => {
    const rates = ratesFromNbp([
      { code: 'USD', mid: 3.9389 },
      { code: 'EUR', mid: 4.2 },
    ]);
    expect(toUsd(1200, 'PLN', rates)).toBe(3.05);
    expect(toUsd(2000, 'USD', rates)).toBe(20);
    expect(toUsd(1000, 'EUR', rates)).toBe(10.66);
    expect(toUsd(100, 'GBP', rates)).toBeNull();
  });

  it('month bounds', () => {
    expect(monthBounds('2026-11-03')).toEqual({ from: '2026-11-01', to: '2026-11-30', key: '2026-11' });
    expect(monthBounds('2027-02-10').to).toBe('2027-02-28');
  });
});

describe('charge time cutoff', () => {
  it('rolls to the next charge once the ~2 a.m. charge has passed', () => {
    const proton: Schedule = { amountCents: 1200, period: 'month', startOn: '2026-11-03', priceChangeOn: null, afterCents: null, endOn: null };
    expect(nextCharge(proton, chargeFrom('2026-12-03', 1))?.on).toBe('2026-12-03');
    expect(nextCharge(proton, chargeFrom('2026-12-03', 2))?.on).toBe('2027-01-03');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});
