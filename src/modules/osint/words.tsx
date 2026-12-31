import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { formatDay } from '@renderer/lib/format';
import type { CardLabel } from './contract';

const t = ru.osint;

/** «5 мин назад»; a day and more ago is a date. */
export function ago(iso: string | null, now: number): string {
  if (!iso) return ru.common.none;
  const min = Math.floor((now - Date.parse(iso)) / 60_000);
  if (min < 1) return t.ago.now;
  if (min < 60) return t.ago.min(min);
  if (min < 48 * 60) return t.ago.h(Math.floor(min / 60));
  if (min < 14 * 24 * 60) return t.ago.d(Math.floor(min / 1440));
  return formatDay(iso.slice(0, 10));
}

export const kindWord = (kind: string): string => t.kinds[kind] ?? kind;

/** A fact as the source wrote it, with our words for its codes and its units. */
export function factWord(label: CardLabel, value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDay(value);
  const known = t.values[value.toLowerCase()];
  if (known) return known;
  const unit = Object.keys(t.units).find((u) => value.endsWith(u) && /\d$/.test(value.slice(0, -u.length)));
  if (unit) return value.slice(0, -unit.length) + t.units[unit]!;
  return label === 'energy' || label === 'zone' ? value.split(';').map((v) => t.values[v.trim()] ?? v.trim()).join(', ') : value;
}

/** «240 м», «3,1 км» */
export const distance = (m: number): string => (m < 950 ? t.metres(Math.round(m / 10) * 10) : t.kilometres((m / 1000).toLocaleString(uiLocale(), { maximumFractionDigits: m < 9500 ? 1 : 0 })));

export const coordinates = (lat: number, lon: number): string => `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
