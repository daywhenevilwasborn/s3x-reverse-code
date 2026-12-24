import type { LeadChannel } from './domain';

/** Ways a lead can be reached, best first. Only the first three can carry a written first message. */
export const REACH_KINDS = ['email', 'instagram', 'facebook', 'useme', 'phone', 'site'] as const;
export type ReachKind = (typeof REACH_KINDS)[number];

const EMAIL = /[^\s@/]+@[^\s@/]+\.[a-z]{2,}/i;
const PHONE = /(?:\+?\d[\s-]?){7,}/;

/**
 * Every way found in a lead's link and contact fields, ordered by usefulness:
 * e-mail, then Instagram, then Facebook, Useme, a phone number, a plain website.
 * A sheet cell may hold several links ("…facebook.com/x    …instagram.com/y"), so all of them count.
 */
export function reachOf(url: string, contact = ''): ReachKind[] {
  const text = `${url} ${contact}`;
  const lower = text.toLowerCase();
  const found = new Set<ReachKind>();
  if (lower.includes('mailto:') || EMAIL.test(text)) found.add('email');
  if (/(?<![\w-])instagram\.com\b/.test(lower)) found.add('instagram');
  if (/(?<![\w-])(?:facebook\.com|fb\.com|fb\.me|m\.me)\b/.test(lower)) found.add('facebook');
  if (/(?<![\w-])useme\.com\b/.test(lower)) found.add('useme');
  if (PHONE.test(contact) || PHONE.test(url.replace(/https?:\/\/\S+/g, ''))) found.add('phone');
  const links = lower.match(/https?:\/\/[^\s]+/g) ?? [];
  if (links.some((l) => !/(?<![\w-])(?:(?:instagram|facebook|fb)\.(?:com|me)|m\.me|useme\.com)\b/.test(l))) found.add('site');
  return REACH_KINDS.filter((k) => found.has(k));
}

/** The written channel to start with; `other` when only a phone or a website is known. */
export function bestChannel(url: string, contact = ''): LeadChannel {
  const first = reachOf(url, contact).find((k) => k === 'email' || k === 'instagram' || k === 'facebook' || k === 'useme');
  return first ?? 'other';
}
