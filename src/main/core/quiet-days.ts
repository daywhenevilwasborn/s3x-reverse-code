// The calendar of the days business letters do not go out, and Warsaw's clock. Shared: the mailboxes send by it
// (agents/mail/send-window.ts) and the leads count by it what can still go out today.

type Region = 'us' | 'pl';

/** Weekday and hour in Warsaw (the owner's clock), whatever the machine's own zone. */
export function warsaw(now: Date): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(now);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  return { weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd), hour };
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

const MONTHS_RU = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
/** «4 янв»: the screens translate it as a date. */
export const dayMonth = (t: Date): string => {
  const { m, d } = warsawDay(t);
  return `${d} ${MONTHS_RU[m - 1]}`;
};

/**
 * When e-mail goes again, or null when it goes now: both regions quiet, so no letter leaves whatever the lead's country.
 * `holidays` = the mechanic «Праздники».
 */
export function mailRestsTill(now: Date, holidays: boolean): Date | null {
  const us = holidays ? holidayResume('us', now) : null;
  const pl = holidays ? holidayResume('pl', now) : null;
  return us && pl ? new Date(Math.min(us.getTime(), pl.getTime())) : null;
}
