import { addDays, type DayKey } from '@shared/dates';

/**
 * What Useme itself writes to a contractor when the client closes an order he made an offer for:
 * «Zlecenie <title> zostało zamknięte.» with the time beside it (account → Powiadomienia → Zlecenia i oferty, ten a page,
 * newest first). The owner opens that page in his own browser and pastes it here, so nothing of ours visits the site.
 * It is also firmer than a look at the order's page (useme-page.ts): Useme says it in words, once, on the day it happened.
 *
 * Copied as HTML, a notice keeps its exact time in the `title` of the date; as plain text only «2 dni temu» is left.
 *
 * Useme does not announce every closing (two of twenty-five in December had no notice), so the account's own list
 * «Moje oferty → Zamknięte oferty» is read as well: it has no days, the offers sent last come first.
 */
export interface ClosedNotice {
  title: string;
  /** the day it was closed; from plain text the latest day the words can mean; null when it cannot be told */
  on: DayKey | null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—' };

/** The text of a copied page: tags dropped, exact dates kept, entities decoded. Plain text goes through unchanged. */
function textOf(pasted: string): string {
  if (!/<[a-z][^>]*>/i.test(pasted)) return pasted;
  return pasted
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*\stitle="(\d{4}-\d{2}-\d{2})[^"]*"[^>]*>/gi, ' $1 ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
      const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
      if (code !== null) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
      return ENTITIES[name!.toLowerCase()] ?? whole;
    });
}

/** The latest day that «52 minuty temu», «wczoraj», «3 dni temu» can mean (Useme rounds: «5 dni» is also 4 and a half). */
function dayOf(words: string, today: DayKey): DayKey | null {
  const exact = /^[\s.|·]*(\d{4}-\d{2}-\d{2})/.exec(words)?.[1];
  if (exact) return exact;
  const said = /^[\s.|·]*(przed chwilą|teraz|wczoraj|(\d+)?\s*(sekund|minut|godzin|dzień|dni|tydzień|tygodni)\p{L}*\s+temu)/iu.exec(words);
  if (!said) return null;
  if (/^wczoraj/i.test(said[1]!)) return addDays(today, -1);
  const n = Number(said[2] ?? 1);
  const unit = said[3]?.toLowerCase() ?? '';
  if (unit.startsWith('d')) return addDays(today, -Math.max(0, n - 1));
  if (unit.startsWith('ty')) return addDays(today, -(n * 7 - 1));
  return today;
}

/**
 * The titles of a copied «Zamknięte oferty» page. The list of open offers looks the same, item for item, and taking it
 * for this one would end every offer on it: only the page whose own menu marks «closed» as the current one is read.
 */
function closedList(html: string): ClosedNotice[] {
  const current = (list: string): boolean => new RegExp(`class="[^"]*sub-element--active[^"]*"[^>]*>\\s*<a\\b[^>]*href="[^"]*/dashboard/offers/${list}/`).test(html);
  if (!current('closed') || current('open')) return [];
  return [...html.matchAll(/<a\b[^>]*href="[^"]*\/jobs\/my-offer\/\d+\/"[^>]*>([\s\S]*?)<\/a>/g)].flatMap((m) => {
    const title = textOf(`<b>${m[1]!}</b>`).replace(/\s+/g, ' ').trim();
    return title ? [{ title, on: null }] : [];
  });
}

/** Every «zostało zamknięte» of a pasted notifications page, in its order; other notices («zmodyfikowane») are passed over. */
export function readClosedNotices(pasted: string, today: DayKey): ClosedNotice[] {
  const page = pasted.slice(0, 2_000_000);
  const text = textOf(page);
  const out: ClosedNotice[] = closedList(page);
  // a title cannot run over the end of another notice: «Zlecenie A zostało zmodyfikowane … Zlecenie B zostało zamknięte» is B
  for (const m of text.matchAll(/(?<!\p{L})Zlecenie\s+((?:(?!\szostało\s)[\s\S]){1,400})\szostało\s+zamknięte/gu)) {
    const title = m[1]!.replace(/\s+/g, ' ').trim();
    if (title) out.push({ title, on: dayOf(text.slice(m.index + m[0].length, m.index + m[0].length + 80), today) });
  }
  return out;
}

/** One order under its title typed, copied or cut from a page: letters and digits only. */
export const titleKey = (title: string): string => title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
