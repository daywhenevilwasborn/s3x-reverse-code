import type { ThemeOverrides } from '@shared/theme';

let applied: string[] = [];

/** Applies theme.json overrides on top of tokens.css (inline custom properties on <html>). */
export function applyTheme(tokens: ThemeOverrides): void {
  const root = document.documentElement;
  for (const name of applied) root.style.removeProperty(name);
  applied = [];
  for (const [name, value] of Object.entries(tokens)) {
    if (!value) continue;
    root.style.setProperty(name, value);
    applied.push(name);
  }
}

/** Current computed value of a token (override or tokens.css default). */
export function tokenValue(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function setReducedMotion(reduced: boolean): void {
  if (reduced) document.documentElement.dataset['motion'] = 'reduced';
  else delete document.documentElement.dataset['motion'];
}
