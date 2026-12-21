import type { DayKey } from '@shared/dates';
import { readClosedNotices, titleKey, type ClosedNotice } from './useme-notices';

/**
 * Useme writes to the contractor's own mailbox when the client closes an order he made an offer for (account settings,
 * «Zlecenie, na które złożyłeś ofertę, zostało zamknięte»). The owner's mailbox forwards those letters to one REVERSE
 * reads, so an offer ends by itself without anything of ours visiting the site.
 */

const USEME = /@(?:[\w-]+\.)*useme\.(?:com|eu)(?!\.?[\w-])/i;
/** The header a mail program writes above a letter forwarded by hand: «Od: Useme <no-reply@useme.com>». */
const FORWARDED = /^[\s>*]*(?:from|od|de|von|от)\s*:.{0,120}@(?:[\w-]+\.)*useme\.(?:com|eu)(?!\.?[\w-])/im;

/** Sent by Useme itself; a mailbox's own forwarding keeps the sender. */
export const sentByUseme = (from: string): boolean => USEME.test(from);

/** A letter of Useme, forwarded by the mailbox or by hand. */
export const isUsemeMail = (from: string, text: string): boolean =>
  sentByUseme(from) || FORWARDED.test(text.replace(/<br\b[^>]*>|<\/(?:p|div)>/gi, '\n').replace(/<(?!\S+@)[^>]*>/g, '').replace(/&lt;/gi, '<'));

/** An offer as a letter may name it. */
export interface NamedOffer {
  id: number;
  /** the order's number on Useme, from the offer's address */
  number: string | null;
  titles: readonly string[];
}

export interface ClosedMail {
  /** orders the letter says are closed, by their titles */
  notices: ClosedNotice[];
  /** for a letter that says it in other words: the offers whose order number stands in its links … */
  byNumber: number[];
  /** … and those whose title stands in its text */
  byTitle: number[];
}

/** «zlecenie … zamknięte», «zamknął zlecenie», «zamknięcie zlecenia», within one sentence or so. */
const CLOSED = /zlecen\p{L}*[^!?]{0,400}?(?<!\p{L})zamkn(?:i[ęe]|[ąęe])\p{L}*|(?<!\p{L})zamkn(?:i[ęe]|[ąęe])\p{L}*[^.!?]{0,80}zlecen/iu;
/** A shorter title («Logo») can stand in any letter by chance. */
const TITLE_MIN = 10;

/** What a letter of Useme says is closed (`on` = the day it was sent, null when unknown); null when it is about something else. */
export function readClosedMail(mail: { subject: string; text: string; on: DayKey | null }, offers: readonly NamedOffer[]): ClosedMail | null {
  const words = mail.text.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ');
  const notices = new Map<string, ClosedNotice>();
  for (const said of [mail.subject, mail.text]) for (const n of readClosedNotices(said, '1970-01-01')) notices.set(titleKey(n.title), { title: n.title, on: mail.on });
  if (notices.size === 0 && !CLOSED.test(`${mail.subject}. ${words}`)) return null;

  const numbers = new Set([...mail.text.matchAll(/\/jobs\/[^\s"'<>]*?,(\d{5,})/g)].map((m) => m[1]!));
  const all = titleKey(`${mail.subject} ${words}`);
  const ids = (test: (o: NamedOffer) => boolean): number[] => (notices.size > 1 ? [] : offers.filter(test).map((o) => o.id)); // several closings in one letter are told apart by their titles only
  return {
    notices: [...notices.values()],
    byNumber: ids((o) => o.number !== null && numbers.has(o.number)),
    byTitle: ids((o) => o.titles.some((t) => titleKey(t).length >= TITLE_MIN && all.includes(titleKey(t)))),
  };
}
