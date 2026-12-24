import type { Db } from '@main/db/connection';
import type { MailboxId } from './outbox-types';

/**
 * Where a real letter lands. A copy of the mailbox's last letter goes to an address of the owner, he looks into the
 * folder and marks it. The marks are kept: without them the same question («is it spam?») came back to him and to the
 * Strategist after every check. The address itself is not kept, only the mail service it belongs to.
 */

export const PLACES = ['inbox', 'promo', 'spam'] as const;
export type Place = (typeof PLACES)[number];

export interface Placement {
  at: string;
  box: MailboxId;
  /** the mail service of the owner's address: gmail.com */
  service: string;
  /** the outbox letter that was copied */
  letter: number;
  /** null = sent, not looked at yet */
  where: Place | null;
}

/** agent_meta: the checks, newest first (JSON) */
export const PLACEMENTS = 'mail.placement';
const KEPT = 40;

export function placementsOf(db: Db): Placement[] {
  const raw = (db.prepare('SELECT value FROM agent_meta WHERE key = ?').get(PLACEMENTS) as { value: string } | undefined)?.value;
  try {
    const list: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(list) ? (list as Placement[]) : [];
  } catch {
    return [];
  }
}

export const withPlacement = (list: Placement[], next: Placement): string => JSON.stringify([next, ...list].slice(0, KEPT));

/** The owner's mark on one check; null when there is no such check. */
export function markedPlacement(list: Placement[], box: MailboxId, at: string, where: Place): string | null {
  const i = list.findIndex((p) => p.box === box && p.at === at);
  return i < 0 ? null : JSON.stringify(list.map((p, k) => (k === i ? { ...p, where } : p)));
}

const NAMES: Record<Place, string> = { inbox: '«Входящие»', promo: '«Промоакции»', spam: '«Спам»' };

/** What the checks say, for the agents who reason about unanswered letters: the last look per mailbox and mail service. */
export function placementLines(list: Placement[]): string[] {
  const last = new Map<string, Placement>();
  for (const p of list) if (p.where && !last.has(`${p.box} ${p.service}`)) last.set(`${p.box} ${p.service}`, p);
  return [...last.values()].map((p) => `- ${p.service}, ящик ${p.box}, ${p.at.slice(0, 10)}: ${NAMES[p.where!]} (копия письма #${p.letter}, смотрел владелец)`);
}
