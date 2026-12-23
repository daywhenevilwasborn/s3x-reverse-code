import { type Region } from './outbox-types';

// When a mailbox may send: the warm-up ramp of a new address and the working hours of each region (Warsaw time).

/**
 * Warm-up of a mailbox (decided 2026-11-03): days since the first letter it sent → letters a day. A free proton.me address
 * stays at 25 at most; more needs an own domain. The owner's cap and the brake on bounces still apply on top.
 */
export const WARMUP: readonly [number, number][] = [
  [0, 6],
  [3, 10],
  [7, 15],
  [14, 20],
  [21, 25],
];

export function warmupCap(days: number): number {
  let cap = WARMUP[0]![1];
  for (const [from, n] of WARMUP) if (days >= from) cap = n;
  return cap;
}

/** Weekday and hour in Warsaw (the owner's clock), whatever the machine's own zone. */
export function warsaw(now: Date): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(now);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  return { weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd), hour };
}

/** US mornings are evenings in Warsaw: the USA mailbox works 15:00–22:00 Warsaw time, the Polish one 09:00–17:00. */
export const WINDOWS: Record<Region, [number, number]> = { us: [15, 22], pl: [9, 17] };

export const windowText = (region: Region): string => `пн–пт, ${WINDOWS[region][0]}:00–${WINDOWS[region][1]}:00 по Варшаве`;

/**
 * The send-time test: 101 letters, 0 replies, so the US mailbox splits its day. Until
 * 18:00 Warsaw (9–12 in the US east) it sends at most half its day, leads with an even id first; from 18:00 the rest, odd
 * ids first. The lead's id is the coin: the quality screen compares replies by the hour the letter actually went.
 */
export const US_LATE_FROM = 18;

export const sendSlotOf = (sentAt: Date): 'early' | 'late' => (warsaw(sentAt).hour < US_LATE_FROM ? 'early' : 'late');

/** `holidays` = the mechanic «Праздники» (settings.reverse.mechanics.holidays): on a quiet day of the region nothing goes. */
export function inWindow(region: Region, now: Date, holidays = false): boolean {
  const { weekday, hour } = warsaw(now);
  if (weekday < 1 || weekday > 5 || hour < WINDOWS[region][0] || hour >= WINDOWS[region][1]) return false;
  return !(holidays && holidayOf(region, now));
}

// Quiet days (decided 23.12.2026). A lead gets one letter, ever: a letter that lands under the holiday mail or in a shop
// that is closed for the day burns the lead. The last week of the year (24.12–01.01) is quiet in both regions, the
// rest are the days the region's small businesses close. Dates are Warsaw's: the US window (15–22) is the same day there.

/** The calendar date in Warsaw. */
export function warsawDay(now: Date): { y: number; m: number; d: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now);
  const n = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { y: n('year'), m: n('month'), d: n('day') };
}

/** Easter Sunday of the Gregorian calendar (the anonymous algorithm). */
export function easterOf(y: number): { m: number; d: number } {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((8 * b + 13) / 25)) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return { m: month, d: ((h + l - 7 * m + 114) % 31) + 1 };
}

const weekdayOf = (y: number, m: number, d: number): number => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
/** The n-th given weekday of a month (1 = first); n = -1 = the last one. */
function nthWeekday(y: number, m: number, weekday: number, n: number): number {
  if (n > 0) return 1 + ((weekday - weekdayOf(y, m, 1) + 7) % 7) + 7 * (n - 1);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return last - ((weekdayOf(y, m, last) - weekday + 7) % 7);
}
const shift = (y: number, m: number, d: number, days: number): { m: number; d: number } => {
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return { m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};

/** The quiet day the date is in the region, by name; null on an ordinary day. */
export function holidayOf(region: Region, now: Date): string | null {
  const { y, m, d } = warsawDay(now);
  const is = (mm: number, dd: number): boolean => m === mm && d === dd;
  if ((m === 12 && d >= 24) || is(1, 1)) return 'конец года';
  if (region === 'us') {
    const wd = weekdayOf(y, m, d);
    // a fixed holiday on a Saturday is kept on Friday, on a Sunday on Monday
    const fixed = (mm: number, dd: number): boolean => is(mm, dd) || (m === mm && wd === 5 && d === dd - 1) || (m === mm && wd === 1 && d === dd + 1);
    if (m === 1 && d === 2 && wd === 1) return 'конец года';
    if (fixed(7, 4)) return 'День независимости';
    if (m === 5 && d === nthWeekday(y, 5, 1, -1)) return 'Memorial Day';
    if (m === 9 && d === nthWeekday(y, 9, 1, 1)) return 'Labor Day';
    const thanks = nthWeekday(y, 11, 4, 4);
    if (m === 11 && (d === thanks || d === thanks + 1)) return 'День благодарения';
    return null;
  }
  const e = easterOf(y);
  const monday = shift(y, e.m, e.d, 1);
  const corpus = shift(y, e.m, e.d, 60);
  if (is(1, 6)) return 'Трёх королей';
  if (is(monday.m, monday.d)) return 'Пасха';
  if (m === 5 && d <= 3) return 'майские';
  if (is(corpus.m, corpus.d)) return 'Божье Тело';
  if (is(8, 15) || is(11, 1) || is(11, 11)) return 'праздник';
  return null;
}

/** The first working day from `now` on that is not quiet: when letters go again (null on an ordinary working day). */
export function holidayResume(region: Region, now: Date): Date | null {
  if (!holidayOf(region, now)) return null;
  let t = new Date(now.getTime());
  for (let i = 0; i < 40; i++) {
    t = new Date(t.getTime() + 86_400_000);
    const wd = warsaw(t).weekday;
    if (wd >= 1 && wd <= 5 && !holidayOf(region, t)) return t;
  }
  return null;
}

/** Working days of the region between two moments that letters could go on (weekdays that are not quiet), `from` excluded. */
export function sendDaysBetween(region: Region, from: Date, to: Date, holidays: boolean): number {
  let n = 0;
  for (let t = from.getTime() + 86_400_000; t <= to.getTime(); t += 86_400_000) {
    const day = new Date(t);
    const wd = warsaw(day).weekday;
    if (wd >= 1 && wd <= 5 && !(holidays && holidayOf(region, day))) n++;
  }
  return n;
}

const MONTHS_RU = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
/** «4 янв»: the screens translate it as a date. */
export const dayMonth = (t: Date): string => {
  const { m, d } = warsawDay(t);
  return `${d} ${MONTHS_RU[m - 1]}`;
};

/** What the mailbox screen says of the window: its hours, or when letters go again after the holidays. */
export function windowNow(region: Region, now: Date, holidays: boolean): string {
  const resume = holidays ? holidayResume(region, now) : null;
  return resume ? `праздники: письма снова с ${dayMonth(resume)}` : windowText(region);
}
