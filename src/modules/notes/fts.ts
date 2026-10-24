import { normalizeTags } from '@shared/text';

/**
 * Turns user input into a safe FTS5 MATCH expression: every word becomes a quoted prefix term,
 * terms are AND-ed. FTS syntax characters and operators typed by the user are never interpreted.
 */
export function toFtsQuery(input: string): string | null {
  const words = input.toLocaleLowerCase('ru-RU').match(/[\p{L}\p{N}_]+/gu) ?? [];
  const unique = [...new Set(words)].slice(0, 12);
  return unique.length ? unique.map((w) => `"${w}"*`).join(' ') : null;
}

/** Splits `#tag` tokens from free text: "#бренд голос" → { text: "голос", tags: ["бренд"] }. */
export function splitTagQuery(input: string): { text: string; tags: string[] } {
  const tags: string[] = [];
  const text = input
    .replace(/(^|\s)#([\p{L}\p{N}_.-]+)/gu, (_m, lead: string, tag: string) => {
      tags.push(tag);
      return lead;
    })
    .replace(/\s+/g, ' ')
    .trim();
  return { text, tags: normalizeTags(tags) };
}

/** Highlight markers used in snippets (control characters never typed by the user). */
export const MARK_OPEN = '\u0002';
export const MARK_CLOSE = '\u0003';
