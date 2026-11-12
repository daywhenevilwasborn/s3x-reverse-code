/**
 * How good a niche looks for US, from one measurement. Pure, so the agent, the screen and the tests agree.
 *
 * Learned from the first research (2026-11-11, 50 phrases, ~200 leading shops): the total sales of the leaders say
 * little about our chances, because broad phrases are held by giants with 100–280k sales that a new shop cannot
 * move. What predicts entry is a YOUNG winner — a leading shop opened this or last year that already sold 100+ —
 * and no giants (50k+ sales) among the leaders. Price matters because a $3 printable needs five times the buyers of
 * a $15 tool. When the source tells how many listings answer the phrase, a crowd costs points too.
 */
export interface Measure {
  /** listings answering the phrase; null when the source does not say */
  results: number | null;
  /** leading shops opened this or last year with 100+ sales */
  youngWinners: number;
  /** their sales a year, summed */
  youngSalesYr: number;
  /** leading shops with 50k+ sales */
  giants: number;
  /** median price in USD (other currencies are converted before) */
  medianUsd: number | null;
}

export type Verdict = 'go' | 'watch' | 'skip';

export const GIANT_SALES = 50_000;

export function scoreOf(m: Measure): number {
  const newcomers = 10 * Math.min(4, Math.max(0, m.youngWinners)) + 12 * Math.log10(1 + Math.max(0, m.youngSalesYr));
  const giants = 7 * Math.max(0, m.giants);
  const price = m.medianUsd === null ? 0 : m.medianUsd >= 15 ? 10 : m.medianUsd >= 8 ? 5 : m.medianUsd < 4 ? -5 : 0;
  const crowd = m.results === null ? 0 : 4 * Math.max(0, Math.log10(1 + m.results) - 3);
  return Math.round((newcomers - giants + price - crowd) * 10) / 10;
}

export function verdictOf(m: Measure): Verdict {
  const s = scoreOf(m);
  if (m.youngWinners >= 2 && m.giants <= 1 && s >= 60) return 'go';
  if (m.youngWinners >= 1 && s >= 40) return 'watch';
  return 'skip';
}

/**
 * Sales a year of one shop. Only the opening year is public, so a shop is taken as opened mid-year; at least half a
 * year counts, so a hit opened last month is not inflated into thousands a year.
 */
export function salesPerYear(sales: number, sinceYear: number, now: Date): number {
  const years = Math.max(0.5, now.getUTCFullYear() + now.getUTCMonth() / 12 - (sinceYear + 0.5));
  return sales / years;
}

/** Shops among the leaders that opened this or last year and already sold 100+. */
export function isYoungWinner(sales: number | null, sinceYear: number | null, now: Date): boolean {
  return !!sales && !!sinceYear && sinceYear >= now.getUTCFullYear() - 1 && sales >= 100;
}

/** Rough rates to compare prices across the currencies a marketplace shows; precise money is not the point here. */
const USD: Record<string, number> = { USD: 1, PLN: 0.25, EUR: 1.08, GBP: 1.27, CAD: 0.73, AUD: 0.65 };
export const toUsd = (amount: number, currency: string): number | null => (USD[currency.toUpperCase()] === undefined ? null : Math.round(amount * USD[currency.toUpperCase()]! * 100) / 100);

export const median = (xs: number[]): number | null => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};
