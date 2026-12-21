import { diffDays, toDayKey, type DayKey } from '@shared/dates';
import { uiLocale } from '../i18n/language';
import { ru } from '../i18n/ru';

const FORMATS = {
  day: { day: 'numeric', month: 'short' },
  dayYear: { day: 'numeric', month: 'short', year: 'numeric' },
  long: { weekday: 'long', day: 'numeric', month: 'long' },
  time: { hour: '2-digit', minute: '2-digit' },
  month: { month: 'long', year: 'numeric' },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

/** making a formatter is slow and lists use many: one per kind and language */
const made = new Map<string, Intl.DateTimeFormat>();
function format(kind: keyof typeof FORMATS, date: Date): string {
  const locale = uiLocale();
  const id = `${locale} ${kind}`;
  let f = made.get(id);
  if (!f) made.set(id, (f = new Intl.DateTimeFormat(locale, FORMATS[kind])));
  return f.format(date);
}

export const todayKey = (): DayKey => toDayKey(new Date());

const keyToDate = (key: DayKey): Date => new Date(`${key}T12:00:00`);

export function formatDay(key: DayKey | null | undefined): string {
  if (!key) return ru.common.none;
  const date = keyToDate(key);
  return format(date.getFullYear() === new Date().getFullYear() ? 'day' : 'dayYear', date).replace('.', '');
}

export const formatLongDay = (key: DayKey): string => format('long', keyToDate(key));
export const formatMonth = (key: DayKey): string => format('month', keyToDate(key));

/** "сегодня", "завтра", "через 3 дня", "2 дня назад", or a date beyond two weeks. */
export function relativeDay(key: DayKey | null | undefined, today: DayKey = todayKey()): string {
  if (!key) return ru.common.none;
  const d = diffDays(today, key);
  if (d === 0) return ru.common.today;
  if (d === 1) return ru.common.tomorrow;
  if (d === -1) return ru.common.yesterday;
  if (d > 1 && d <= 14) return ru.common.inDays(d);
  if (d < -1 && d >= -14) return ru.common.daysAgo(-d);
  return formatDay(key);
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : format('time', date);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return ru.common.none;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return ru.common.none;
  return `${formatDay(toDayKey(date))} ${format('time', date)}`;
}

export function formatMoney(amount: number | null, currency: string): string {
  if (amount === null) return ru.common.none;
  try {
    return new Intl.NumberFormat(uiLocale(), { style: 'currency', currency, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

export const isOverdue = (key: DayKey | null | undefined, today: DayKey = todayKey()): boolean => !!key && key < today;
