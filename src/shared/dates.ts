/**
 * Calendar helpers.
 *
 * A `DayKey` is a calendar day in the user's local time zone written as `YYYY-MM-DD`.
 * Only the conversion from an instant (`Date`) to a key looks at the local zone; all arithmetic
 * on keys is done in UTC, so it never drifts across DST changes and is identical in every zone.
 */
export type DayKey = string;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MS_PER_DAY = 86_400_000;

const pad2 = (n: number): string => String(n).padStart(2, '0');
const fmt = (y: number, m: number, d: number): DayKey => `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;

export function isDayKey(value: unknown): value is DayKey {
  if (typeof value !== 'string') return false;
  const m = DAY_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

export function isTime(value: unknown): value is string {
  return typeof value === 'string' && TIME_RE.test(value);
}

function keyToUtcMs(key: DayKey): number {
  const m = DAY_RE.exec(key);
  if (!m || !isDayKey(key)) throw new RangeError(`invalid day key: ${key}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function utcMsToKey(ms: number): DayKey {
  const d = new Date(ms);
  return fmt(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** Local calendar day of an instant. */
export function toDayKey(date: Date): DayKey {
  return fmt(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/** Local calendar day of an ISO timestamp, or null for empty/invalid input. */
export function dayKeyOfIso(iso: string | null | undefined): DayKey | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : toDayKey(d);
}

/** Local `HH:MM` of an instant. */
export function toTimeOfDay(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function addDays(key: DayKey, days: number): DayKey {
  return utcMsToKey(keyToUtcMs(key) + Math.trunc(days) * MS_PER_DAY);
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function diffDays(from: DayKey, to: DayKey): number {
  return Math.round((keyToUtcMs(to) - keyToUtcMs(from)) / MS_PER_DAY);
}

export function minDay(a: DayKey, b: DayKey): DayKey {
  return a <= b ? a : b;
}

export function maxDay(a: DayKey, b: DayKey): DayKey {
  return a >= b ? a : b;
}

/** 0 = Monday ... 6 = Sunday. */
export function weekdayIndex(key: DayKey): number {
  return (new Date(keyToUtcMs(key)).getUTCDay() + 6) % 7;
}

export function startOfMonth(key: DayKey): DayKey {
  return `${key.slice(0, 7)}-01`;
}

export function addMonths(key: DayKey, months: number): DayKey {
  const d = new Date(keyToUtcMs(startOfMonth(key)));
  return utcMsToKey(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + Math.trunc(months), 1));
}

/** 42 consecutive days (6 weeks, Monday first) covering the month that contains `key`. */
export function monthGrid(key: DayKey): DayKey[] {
  const first = startOfMonth(key);
  const start = addDays(first, -weekdayIndex(first));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

/** Combines a day key and optional `HH:MM` into a local `Date`. */
export function localDateTime(key: DayKey, time: string | null | undefined): Date {
  const m = DAY_RE.exec(key);
  if (!m) throw new RangeError(`invalid day key: ${key}`);
  const [h, min] = time && isTime(time) ? time.split(':').map(Number) : [0, 0];
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h ?? 0, min ?? 0, 0, 0);
}

/**
 * The hour on the owner's clock (Europe/Warsaw), whatever zone the machine is set to (14.12: the PC was on Moscow time, so
 * «night» jobs ran at 22:00 in Wrocław). Night windows, the morning circle and the sleep use this.
 */
export function ownerHour(now: Date): number {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', hour: 'numeric', hour12: false }).formatToParts(now).find((p) => p.type === 'hour')?.value;
  return Number(h ?? now.getHours()) % 24;
}
