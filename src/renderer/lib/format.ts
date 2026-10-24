import { diffDays, toDayKey, type DayKey } from '@shared/dates';
import { ru } from '../i18n/ru';

const dayFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const dayYearFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
const longFmt = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
const timeFmt = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const monthFmt = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' });

export const todayKey = (): DayKey => toDayKey(new Date());

const keyToDate = (key: DayKey): Date => new Date(`${key}T12:00:00`);

export function formatDay(key: DayKey | null | undefined): string {
  if (!key) return ru.common.none;
  const date = keyToDate(key);
  return (date.getFullYear() === new Date().getFullYear() ? dayFmt : dayYearFmt).format(date).replace('.', '');
}

export const formatLongDay = (key: DayKey): string => longFmt.format(keyToDate(key));
export const formatMonth = (key: DayKey): string => monthFmt.format(keyToDate(key));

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
  return Number.isNaN(date.getTime()) ? '' : timeFmt.format(date);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return ru.common.none;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return ru.common.none;
  return `${formatDay(toDayKey(date))} ${timeFmt.format(date)}`;
}

export function formatMoney(amount: number | null, currency: string): string {
  if (amount === null) return ru.common.none;
  try {
    return new Intl.NumberFormat('ru-RU', { style: 'currency', currency, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

export const isOverdue = (key: DayKey | null | undefined, today: DayKey = todayKey()): boolean => !!key && key < today;
