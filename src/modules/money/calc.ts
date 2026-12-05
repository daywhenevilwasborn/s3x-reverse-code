/** Pure money arithmetic: when a recurring item is charged, at what price, and what that is in dollars. */

export type Period = 'month' | 'year' | 'once';

export interface Schedule {
  amountCents: number;
  period: Period;
  /** YYYY-MM-DD of the first charge */
  startOn: string;
  /** from this day on the price is afterCents */
  priceChangeOn: string | null;
  afterCents: number | null;
  /** last day it is paid; null = runs on */
  endOn: string | null;
}

export interface Charge {
  on: string;
  cents: number;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** startOn + n months, the day clamped to the month's length (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + n;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(Math.min(d, last))}`;
}

export function priceOn(s: Schedule, day: string): number {
  return s.priceChangeOn && s.afterCents !== null && day >= s.priceChangeOn ? s.afterCents : s.amountCents;
}

/** Every charge of the item with from <= day <= to (both inclusive). */
export function chargesBetween(s: Schedule, from: string, to: string): Charge[] {
  const out: Charge[] = [];
  const step = s.period === 'year' ? 12 : 1;
  for (let k = 0; k < 600; k += 1) {
    const on = k === 0 ? s.startOn : addMonths(s.startOn, k * step);
    if (on > to || (s.endOn && on > s.endOn)) break;
    if (on >= from) out.push({ on, cents: priceOn(s, on) });
    if (s.period === 'once') break;
  }
  return out;
}

/** The day + n calendar days (YYYY-MM-DD). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Subscriptions are taken from the card at about 2 a.m. local time (owner, 03.12.2026). */
export const CHARGE_HOUR = 2;

/** The first day whose charge is still ahead: today until CHARGE_HOUR, tomorrow after it. */
export function chargeFrom(today: string, localHour: number): string {
  return localHour >= CHARGE_HOUR ? addDays(today, 1) : today;
}

/** The next charge on or after the day, or null when there is none. */
export function nextCharge(s: Schedule, day: string): Charge | null {
  return chargesBetween(s, day, addMonths(day, s.period === 'year' ? 13 : 2))[0] ?? null;
}

/** units of a currency for one dollar; USD is always 1 */
export type Rates = Record<string, number>;

export function toUsd(cents: number, currency: string, rates: Rates): number | null {
  const cur = currency.toUpperCase();
  const per = cur === 'USD' ? 1 : rates[cur];
  if (!per) return null;
  return Math.round((cents / 100 / per) * 100) / 100;
}

/** NBP table A (PLN per unit of each currency) → units per one dollar for PLN and every listed currency. */
export function ratesFromNbp(table: { code: string; mid: number }[]): Rates {
  const usd = table.find((r) => r.code === 'USD')?.mid;
  if (!usd) return {};
  const out: Rates = { PLN: usd };
  for (const r of table) if (r.code !== 'USD' && r.mid > 0) out[r.code] = usd / r.mid;
  return out;
}

/** First and last day of the calendar month that holds the day. */
export function monthBounds(day: string): { from: string; to: string; key: string } {
  const key = day.slice(0, 7);
  const from = `${key}-01`;
  const to = addMonths(from, 1);
  const last = new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, 0)).getUTCDate();
  return { from, to: `${key}-${pad(last)}`, key };
}
