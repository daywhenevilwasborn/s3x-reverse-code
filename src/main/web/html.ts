import { charOf } from '@shared/text';

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** The few entities pages really use, decoded without a DOM. A number that is no character stays as it was written. */
export const decodeEntities = (s: string): string =>
  s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos|nbsp));/gi, (whole, hex?: string, dec?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole;
    return charOf(hex ? parseInt(hex, 16) : Number(dec), whole);
  });

/** The text of a piece of HTML on one line. */
export const stripTags = (html: string): string => decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
