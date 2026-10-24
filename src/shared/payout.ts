/**
 * What is left in the hand after Useme, for a freelancer without a company who transfers the copyright.
 * Reverse-engineered from Useme's own calculator (20.10.2026): 1100 PLN → commission 107.80, PIT 60, net 932.20.
 * An estimate: Useme changes its rates, and a different copyright option changes the tax.
 */
export const USEME_COMMISSION = 0.098;
/** PIT 12% on half of the amount after the commission (the 50% cost of copyright), rounded to whole zlotys */
const PIT_BASE = 0.5;
const PIT_RATE = 0.12;

export interface Payout {
  commission: number;
  gross: number;
  tax: number;
  net: number;
}

const cents = (x: number) => Math.round(x * 100) / 100;

export function usemePayout(price: number): Payout {
  const commission = cents(price * USEME_COMMISSION);
  const gross = cents(price - commission);
  const tax = Math.round(gross * PIT_BASE * PIT_RATE);
  return { commission, gross, tax, net: cents(gross - tax) };
}
