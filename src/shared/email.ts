/** Pure helpers for the e-mail side of outreach: pulling an address out of a free-form contact, reading a bounce message. */

const EMAIL = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/** The first e-mail address in a contact string ("a@b.com  instagram.com/x  +1-555…"), lower-cased; null when there is none. */
export function extractEmail(contact: string): string | null {
  const found = contact.match(EMAIL);
  return found?.[0]?.toLowerCase() ?? null;
}

export function extractEmails(text: string): string[] {
  return [...new Set((text.match(EMAIL) ?? []).map((e) => e.toLowerCase()))];
}

export const BOUNCE_REASONS = ['no_user', 'spam_filter', 'mailbox_full', 'other'] as const;
export type BounceReason = (typeof BOUNCE_REASONS)[number];

export interface ParsedBounce {
  reason: BounceReason;
  /** the recipient the message could not be delivered to, when the text names one */
  address: string | null;
}

/** The addresses that are the sender's own (a bounce mentions them too) and so are never "the recipient". */
const OWN_DOMAINS = ['proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me'];

/**
 * Reads the text of a delivery-failure message (Proton's "Undelivered Mail Returned to Sender", Gmail's
 * "Delivery Status Notification", a pasted SMTP line). The recipient is the address named right after the
 * failure marker, else the first address that is not the sender's own.
 */
export function parseBounce(text: string): ParsedBounce {
  const t = text.toLowerCase();
  let reason: BounceReason = 'other';
  // Yahoo says «552 1 Requested mail action aborted, mailbox not found» (17.12 Elm House): it was read as a spam
  // filter, so the dead address stayed «blocked» instead of «bad» and the site's other address never got the letter
  if (/(5\.1\.1|5\.1\.10|user unknown|no such user|does not exist|doesn'?t exist|unknown user|recipient (?:address )?rejected|no mailbox|mailbox not found|(?:user|recipient|address) not found|address couldn'?t be found|invalid (?:recipient|address)|account (?:has been )?disabled)/.test(t)) {
    reason = 'no_user';
  } else if (/(spam|blocked|blacklist|blocklist|dnsbl|reputation|policy|rejected as|high probability|denied)/.test(t)) {
    reason = 'spam_filter';
  } else if (/(mailbox (?:is )?full|over quota|quota exceeded|5\.2\.2|insufficient storage)/.test(t)) {
    reason = 'mailbox_full';
  }

  const marker = text.match(/(?:final-recipient|original-recipient)\s*:\s*(?:rfc822\s*;\s*)?<?([^\s<>;]+@[^\s<>;]+)/i) ?? text.match(/<([^\s<>]+@[^\s<>]+)>\s*:\s*host/i);
  let address = marker?.[1]?.toLowerCase().replace(/[>,.;]+$/, '') ?? null;
  if (!address) {
    address =
      extractEmails(text).find((e) => !OWN_DOMAINS.some((d) => e.endsWith(`@${d}`)) && !e.startsWith('mailer-daemon@') && !e.startsWith('postmaster@')) ?? null;
  }
  return { reason, address };
}

export type EmailState = 'unknown' | 'ok' | 'risky' | 'blocked' | 'bad';

/** Prefix of email_detail for a domain whose server says «OK» to any made-up address (ainsleyhub.com took
 *  info@ and a random string alike, then bounced the letter). Its «OK» proves nothing, so no automatic letter goes there. */
export const ACCEPT_ALL = 'accept-all';
export const isAcceptAll = (state: EmailState | string | null | undefined, detail: string | null | undefined): boolean =>
  state === 'risky' && (detail ?? '').startsWith(ACCEPT_ALL);

/**
 * How to read an SMTP answer to `RCPT TO`:
 *   250/251            the server accepts the mailbox (a catch-all server says that for anything, so this is "ok", not a promise)
 *   550 5.1.1 etc.     the mailbox does not exist → bad
 *   other 5xx          refused for a reason that is about the sender / policy, the mailbox may still exist → blocked
 *   4xx                try later (greylisting): the address exists as far as we can tell → risky
 */
/**
 * A refusal about US (our home IP has no reverse DNS, sits on a residential block list, our domain is not the sender's
 * source), not about their mailbox (twelve leads were marked «blocked» for «5.7.25 Forward-confirmed reverse DNS
 * failed» and would never have been written to). It says nothing about the address: «unknown».
 */
export const SENDER_SIDE =
  /dnsbl|blocklist|blacklist|spamhaus|abusix|\brbl\b|reputation|ip.*(?:block|listed)|reverse dns|\brdns\b|\bptr\b|5\.7\.25|sender[_ ]source|mail_?from_?domain|\bspf\b|client host|dynamic ip|residential|not (?:authori[sz]ed|allowed) to send|helo|ehlo/i;

export function classifyRcpt(code: number, message: string): { state: EmailState; detail: string } {
  const detail = `${code} ${message.replace(/\s+/g, ' ').trim()}`.slice(0, 200);
  if (code === 250 || code === 251) return { state: 'ok', detail };
  if (code >= 400 && code < 500) return { state: 'risky', detail };
  if (code >= 500) {
    return /5\.1\.1|5\.1\.10|no such (?:user|recipient)|does not exist|user unknown|unknown user|invalid (?:recipient|address)|no mailbox|not found|disabled|unrout(?:e)?able address/i.test(message)
      ? { state: 'bad', detail }
      : { state: 'blocked', detail };
  }
  return { state: 'unknown', detail };
}
