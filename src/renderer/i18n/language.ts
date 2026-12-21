import { UI_LOCALE, type UiLanguage } from '@shared/domain';
import { makeTranslator, type Translate } from './translator';

/**
 * The interface language of this process (the window and the main process each keep their own). Russian is the source
 * and needs nothing; the Polish and the English dictionary are read only when chosen.
 */

let current: UiLanguage = 'ru';
let translate: Translate | null = null;
let asked = 0;
const ready = new Map<UiLanguage, Translate>();

/** Switches the language; false when a newer switch overtook this one while its dictionary was being read. */
export async function loadUiLanguage(next: UiLanguage): Promise<boolean> {
  const mine = ++asked;
  if (next !== 'ru' && !ready.has(next)) {
    const dict = next === 'pl' ? (await import('./pl-dict.json')).default : (await import('./en-dict.json')).default;
    ready.set(next, makeTranslator(next, dict as Record<string, string>));
  }
  if (mine !== asked) return false;
  current = next;
  translate = ready.get(next) ?? null;
  return true;
}

export const uiLanguage = (): UiLanguage => current;

/** The locale dates and numbers are written in. */
export const uiLocale = (): string => UI_LOCALE[current];

/** The text in the chosen language (the same text when it is Russian or not in the dictionary). */
export const tr = (text: string): string => translate?.(text) ?? text;
