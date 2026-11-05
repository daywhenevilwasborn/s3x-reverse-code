/** Shapes of the mail screen (pure types, shared with the renderer). */
export type Region = 'us' | 'pl';
/** A mailbox: the first of a region has the region's own id, extra ones are 'us.2'…'us.4', 'pl.2'…'pl.4'. */
export const MAILBOX_IDS = ['us', 'us.2', 'us.3', 'us.4', 'pl', 'pl.2', 'pl.3', 'pl.4'] as const;
export type MailboxId = (typeof MAILBOX_IDS)[number];
export const regionOf = (id: MailboxId): Region => (id.startsWith('pl') ? 'pl' : 'us');

/**
 * One letter writer per mailbox (05.11, Lelouch): each writes only for its own mailbox, with its own limit, level and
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

