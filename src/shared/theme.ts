/**
 * Theme lab contract. Default values live only in `src/renderer/styles/tokens.css`; `theme.json`
 * in userData stores the user's overrides. Only the tokens listed here can be overridden.
 */
export const THEME_COLOR_TOKENS = [
  '--bg',
  '--bg-2',
  '--panel',
  '--panel-2',
  '--hair-color',
  '--text',
  '--muted',
  '--dim',
  '--accent',
  '--hush',
  '--pulse',
  '--frame',
  '--glitch',
  '--glitch-text',
  '--dot-new',
  '--dot-ok',
  '--accent-spade',
  '--accent-fleur',
  '--accent-diamond',
  '--accent-ring',
  '--chrome-1',
  '--chrome-2',
  '--chrome-3',
] as const;
export type ThemeColorToken = (typeof THEME_COLOR_TOKENS)[number];

export const THEME_SIZE_TOKENS = {
  '--radius': { min: 0, max: 4 },
  '--radius-sm': { min: 0, max: 4 },
  '--font-size': { min: 11, max: 18 },
  '--font-size-mono': { min: 10, max: 16 },
  '--font-size-title': { min: 14, max: 40 },
  '--space': { min: 4, max: 16 },
  '--bracket': { min: 0, max: 40 },
} as const;
export type ThemeSizeToken = keyof typeof THEME_SIZE_TOKENS;

export type ThemeOverrides = Partial<Record<ThemeColorToken | ThemeSizeToken, string>>;

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const PX_RE = /^(\d{1,3}(?:\.\d{1,2})?)px$/;

export function isThemeColorToken(name: string): name is ThemeColorToken {
  return (THEME_COLOR_TOKENS as readonly string[]).includes(name);
}

export function isThemeSizeToken(name: string): name is ThemeSizeToken {
  return Object.prototype.hasOwnProperty.call(THEME_SIZE_TOKENS, name);
}

/** Keeps only known tokens with safe values; anything else is dropped (theme.json is user-editable). */
export function sanitizeTheme(input: unknown): ThemeOverrides {
  const out: ThemeOverrides = {};
  if (!input || typeof input !== 'object') return out;
  for (const [name, value] of Object.entries(input as Record<string, unknown>)) {
    if (typeof value !== 'string') continue;
    const v = value.trim();
    if (isThemeColorToken(name) && COLOR_RE.test(v)) {
      out[name] = v.toLowerCase();
    } else if (isThemeSizeToken(name)) {
      const m = PX_RE.exec(v);
      const range = THEME_SIZE_TOKENS[name];
      if (m && Number(m[1]) >= range.min && Number(m[1]) <= range.max) out[name] = `${Number(m[1])}px`;
    }
  }
  return out;
}

export interface ThemeFile {
  version: 1;
  tokens: ThemeOverrides;
}
