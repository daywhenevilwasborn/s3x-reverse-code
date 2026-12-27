/** Small text helpers shared by main and renderer. */

/** Russian plural form: pluralRu(5, 'лид', 'лида', 'лидов') -> 'лидов'. */
export function pluralRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(n));
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

export function truncate(text: string, max: number, ellipsis = '…'): string {
  if (max <= 0) return '';
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - ellipsis.length)) + ellipsis;
}

/**
 * A task's result as a person reads it: without the machine's part (a ```json block, a bare list of objects) and the
 * marks of markdown. The scout and the sieve answer for code, and the wall of finished work showed «json [ {"id": 66…» (27.12).
 */
export function readableResult(result: string): string {
  return result
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/^\s*[[{][\s\S]*[\]}]\s*$/, ' ')
    .replace(/[#*_`>|]+|(?<=^|\n)\s*-+\s/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True for absolute http: / https: URLs. Everything else (file:, javascript:, data:, relative) is rejected. */
export function isHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 2000) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0;
  } catch {
    return false;
  }
}

export function isHttpsUrl(value: unknown): boolean {
  return isHttpUrl(value) && String(value).toLowerCase().startsWith('https:');
}

const EMOJI_RE = /\p{Extended_Pictographic}/u;
const EMOJI_RE_G = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;

export function hasEmoji(text: string): boolean {
  return EMOJI_RE.test(text);
}

export function stripEmoji(text: string): string {
  return text.replace(EMOJI_RE_G, '');
}

/** Lowercase, trimmed, de-duplicated tags without leading '#'. */
export function normalizeTags(input: string | readonly string[]): string[] {
  const raw = typeof input === 'string' ? input.split(/[\s,;]+/) : input;
  const out: string[] = [];
  for (const item of raw) {
    const tag = item.trim().replace(/^#+/, '').toLowerCase().slice(0, 40);
    if (tag && /^[\p{L}\p{N}_\-.]+$/u.test(tag) && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/** Origin-only preview of a URL (`https://example.com/…`) so the full secret URL is never displayed. */
export function urlHostPreview(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}/…`;
  } catch {
    return '';
  }
}

/** The character of a numeric code («&#8217;»), or `otherwise` when no such character exists: a page may name any number. */
export const charOf = (code: number, otherwise = ''): string => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : otherwise);

/** The address is on this domain or below it: «api.groq.com» is on groq.com, «groq.com.example.org» is not. */
export function onDomain(url: string, domain: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  } catch {
    return false;
  }
}
