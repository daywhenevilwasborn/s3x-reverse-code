/** Shapes of the mail screen (pure types, shared with the renderer). */
import type { Placement } from './placement';

export type Region = 'us' | 'pl';
/** A mailbox: the first of a region has the region's own id, extra ones are 'us.2'…'us.4', 'pl.2'…'pl.4'. */
export const MAILBOX_IDS = ['us', 'us.2', 'us.3', 'us.4', 'pl', 'pl.2', 'pl.3', 'pl.4'] as const;
export type MailboxId = (typeof MAILBOX_IDS)[number];
export const regionOf = (id: MailboxId): Region => (id.startsWith('pl') ? 'pl' : 'us');

/**
 * One letter writer per mailbox: each writes only for its own mailbox, with its own limit, level and
 * training. The first mailbox of a region keeps the old writers ('letters', 'letters-pl'); extra ones are 'letters-us2'…
 */
export const writerSlug = (id: MailboxId): string => (id === 'us' ? 'letters' : id === 'pl' ? 'letters-pl' : `letters-${id.replace('.', '')}`);
export const WRITER_SLUGS: readonly string[] = MAILBOX_IDS.map(writerSlug);
export const isWriter = (slug: string): boolean => WRITER_SLUGS.includes(slug);
export const mailboxOfWriter = (slug: string): MailboxId | null => MAILBOX_IDS.find((id) => writerSlug(id) === slug) ?? null;
/** A mailbox id from a stored value: a removed mailbox's letters carry «us.2~2026-11-05». */
export const asMailbox = (v: string | null | undefined): MailboxId | null => {
  const base = (v ?? '').split('~')[0];
  return (MAILBOX_IDS as readonly string[]).includes(base ?? '') ? (base as MailboxId) : null;
};

export interface MailboxInfo {
  id: MailboxId;
  region: Region;
  /** the region's first mailbox: it cannot be removed */
  main: boolean;
  preset: string;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  fromName: string;
  fromEmail: string;
  perDay: number;
  /** today's real cap: the warm-up ramp keeps a young mailbox below perDay */
  capToday: number;
  sentToday: number;
  enabled: boolean;
  auto: boolean;
  verifiedAt: string | null;
  lastError: string;
  hasPassword: boolean;
  /** the autosender's working hours, for the screen */
  window: string;
  /** approved letters of this mailbox that stand because it does not send by itself */
  standing: number;
  /** the last check of where a copy of its letter landed; null = never checked */
  placement: Placement | null;
}

export interface OutboxItem {
  id: number;
  region: Region;
  /** the mailbox it went from (sent letters only) */
  mailbox: string | null;
  leadId: number;
  leadName: string;
  to: string;
  subject: string;
  body: string;
  status: 'ready' | 'held' | 'sent' | 'failed' | 'skipped';
  issues: string[];
  error: string;
  createdAt: string;
  sentAt: string | null;
}


/** Where a fact of a letter stands on: the browser saw it (with a photo), the page's code had it, Google measured it, the check wrote those words down, or nothing. */
export type DossierSource = 'browser' | 'code' | 'pagespeed' | 'crux' | 'words' | 'none';

/** One fact a letter states about the business, with what it stands on. */
export interface DossierClaim {
  /** the fact (a Claim of leads/presend), «quote» for words in quotes, «unread» for a fact nothing can check */
  claim: string;
  /** the sentence of the letter (or the subject) that states it */
  sentence: string;
  /** proven by its source · stale (still true, the figures moved) · unproven */
  state: 'proven' | 'stale' | 'unproven';
  source: DossierSource;
  /** YYYY-MM-DD the source saw it */
  at: string | null;
  /** the source's own figures or words: «34/100, 8.1», «6.2», the quoted words */
  detail: string;
}

/** What changed in a letter after it was let go: its address, its subject, its speed figures, its links, other text. */
export interface DossierChange {
  what: 'to' | 'subject' | 'figures' | 'links' | 'text';
  before: string;
  after: string;
}

/**
 * The dossier of one letter (23.12): the task it came from and its goal, who wrote it and with which model, what was
 * read, every fact it states with what that fact stands on, the address and how it was checked, who let it go and what
 * changed after that, and how it ended. Built from what the base already keeps; nothing in it is guessed.
 */
export interface LetterDossier {
  id: number;
  status: OutboxItem['status'];
  region: Region;
  createdAt: string;
  task: { id: number; title: string; agent: string; at: string } | null;
  engine: { name: string; model: string; calls: number; tools: number; tokens: number } | null;
  /** pages and sites the task read with its tools; tainted = text nobody vouched for entered it */
  read: { tools: number; tainted: boolean };
  site: { url: string; checkedAt: string | null; problems: string[]; browser: boolean };
  claims: DossierClaim[];
  address: { to: string; state: string; checkedAt: string | null; ownDomain: boolean; catchAll: boolean };
  approval: { by: '' | 'owner' | 'trust' | 'code'; at: string | null; known: boolean; changes: DossierChange[] };
  /** the checks' remarks now · those the owner let the letter go over */
  remarks: string[];
  overridden: string[];
  outcome: { sentAt: string | null; mailbox: string | null; lead: string; error: string };
}
