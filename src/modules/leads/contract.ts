import { z } from 'zod';
import type { DayKey } from '@shared/dates';
import {
  LANGUAGES,
  LEAD_CHANNELS,
  LEAD_STATUSES,
  type Language,
  type LeadChannel,
  type LeadStatus,
  type TemplatePurpose,
} from '@shared/domain';
import { command, defineContract, mutation, NoInput, query } from '@shared/ipc';
import type { SiteSignals } from './signals-shared';
import type { SeoReport } from './seo-audit';
import { zDayKey, zId, zSearch, zTitle, zUrlOrEmpty } from '@shared/schemas';
import { BOUNCE_REASONS, type BounceReason, type EmailState } from '@shared/email';
import type { OutreachMeter } from '@shared/types';
import type { SiteProblem } from './site-check';
import { SCREEN_STATES, type ScreenState } from './screen';

export interface Lead {
  id: number;
  name: string;
  channel: LeadChannel;
  url: string;
  /** e-mail address, @handle or phone — whatever is needed to send the message by hand */
  contact: string;
  niche: string;
  city: string;
  language: Language;
  status: LeadStatus;
  notes: string;
  lastContactAt: string | null;
  lastContactOn: DayKey | null;
  nextFollowUpOn: DayKey | null;
  followUpsSent: number;
  cooldownUntil: DayKey | null;
  /** how far the address of an e-mail lead can be trusted (see migration 003) */
  emailState: EmailState;
  emailCheckedAt: string | null;
  emailDetail: string;
  /** a "no" or an address that bounced for good: never offered, enqueued or marked sent again */
  doNotContact: boolean;
  /** how strong the reason to write is, from a look at the lead's own site (see screen.ts) */
  screenState: ScreenState;
  screenScore: number;
  screenCheckedAt: string | null;
  /** the site is dead: the business may have closed, find out it is open before writing */
  checkAlive: boolean;
  /** buying signals read from the lead's own site (ads, AI readiness, who made it); null = not read yet */
  signals: SiteSignals | null;
  /** our letter got an automatic reply (nobody read it); the lead stays open */
  autoReplyAt: string | null;
  /** another channel to write to, found in the auto-reply: '' | facebook | instagram | email */
  altChannel: '' | 'facebook' | 'instagram' | 'email';
  altContact: string;
  /** when the message on the second channel was sent by hand */
  altSentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OutreachLogEntry {
  id: number;
  leadId: number | null;
  channel: LeadChannel;
  kind: 'initial' | 'followup';
  followUpNumber: number | null;
  templateId: number | null;
  variantId: number | null;
  sentAt: string;
  day: DayKey;
}

/** Field schemas without defaults (zod applies defaults even inside .partial()). */
const leadFields = z.object({
  name: zTitle,
  channel: z.enum(LEAD_CHANNELS),
  url: zUrlOrEmpty,
  contact: z.string().trim().max(200),
  niche: z.string().trim().max(120),
  city: z.string().trim().max(120),
  language: z.enum(LANGUAGES),
  status: z.enum(LEAD_STATUSES),
  notes: z.string().max(5000),
  nextFollowUpOn: zDayKey.nullable(),
});

export const LeadPatchSchema = leadFields.partial();
export const LeadCreateSchema = leadFields.partial().required({ name: true, channel: true });
export type LeadPatch = z.output<typeof LeadPatchSchema>;
export type LeadCreate = z.output<typeof LeadCreateSchema>;

export const LEAD_SORTS = ['updated', 'created', 'name', 'nextFollowUp', 'reason'] as const;

export const LeadQuerySchema = z
  .object({
    q: zSearch.optional(),
    statuses: z.array(z.enum(LEAD_STATUSES)).max(8).optional(),
    channels: z.array(z.enum(LEAD_CHANNELS)).max(5).optional(),
    /** only leads whose follow-up is due today or overdue */
    dueOnly: z.boolean().optional(),
    screens: z.array(z.enum(SCREEN_STATES)).max(6).optional(),
    sort: z.enum(LEAD_SORTS).prefault('updated'),
    limit: z.number().int().min(1).max(5000).prefault(500),
    offset: z.number().int().min(0).prefault(0),
  })
  .prefault({});
export type LeadQuery = z.output<typeof LeadQuerySchema>;

export const SEND_KINDS = ['initial', 'followup'] as const;
export type SendKindValue = (typeof SEND_KINDS)[number];

export interface ComposeResult {
  leadId: number;
  kind: SendKindValue;
  followUpNumber: number | null;
  /** Templates with the right purpose for this lead's channel. */
  templates: { id: number; name: string; language: Language; purpose: TemplatePurpose; channel: LeadChannel | null }[];
  templateId: number | null;
  languageFallback: boolean;
  variants: { id: number; label: string }[];
  variantId: number | null;
  /** first line of the template when it reads `Subject: …` (e-mail); the text is then what follows */
  subject: string;
  text: string;
  missing: string[];
  unknown: string[];
}

export interface BounceResult {
  lead: Lead;
  reason: BounceReason;
  address: string | null;
  /** this very message was handled before: nothing was changed */
  known?: true;
}

export interface SiteAnalysis {
  lead: Lead;
  problems: SiteProblem[];
  /** the clause that continues "I came across {name} and …" (empty when nothing was found) */
  finding: string;
  builder: string | null;
  year: number | null;
  /** what the check saw: where booking was found, or which pages it read before saying there is none */
  evidence?: string;
  /** the country of the business as its own site says it (ISO code), when the site says it */
  country?: string;
  countryWhy?: string;
  /** Google's phone test, when it was measured */
  speed?: { score: number; lcp: number };
  /** Google's data of the real visitors on phones (Chrome UX Report), when it was read */
  field?: { lcp: number | null; inp: number | null; at: string };
  certKind?: 'self_signed' | 'expired' | 'mismatch' | 'other';
  /** the exact text, images or links behind a visible problem, quoted for the letter */
  seen?: Partial<Record<SiteProblem, string>>;
  /** what the business says it is: its page's title and description */
  about?: string;
}

/** A look at sites that is going on right now (one lead, or the background pass); `total` 0 = the length is not known. */
export interface LeadWork {
  key: string;
  kind: 'site' | 'screen' | 'search';
  /** the lead's name, for a look at one lead */
  name: string;
  done: number;
  total: number;
}

export interface ScreenStats {
  /** leads still in play (new or queued) by what the look at their site said */
  counts: Record<ScreenState, number>;
  /** of the strong ones: the site is dead, the business may be closed */
  checkAlive: number;
  active: number;
}

/** What the outreach has produced so far: who was written to and who answered, split by what could explain the difference. */
export interface OutcomeRow {
  key: string;
  /** leads written to (first message) */
  sent: number;
  /** of them: answered, called, won */
  answered: number;
}

export interface Outcomes {
  totals: OutcomeRow;
  byNiche: OutcomeRow[];
  byCity: OutcomeRow[];
  byChannel: OutcomeRow[];
  byTemplate: OutcomeRow[];
  byReason: OutcomeRow[];
  /** messages sent per day, last 14 days (oldest first) */
  perDay: { day: string; sent: number }[];
}

export interface VerifyQueueResult {
  checked: number;
  results: { id: number; name: string; state: EmailState }[];
}

export interface OutreachSnapshot {
  meters: OutreachMeter[];
  followUpsDue: number;
  queued: number;
  /** contacts still possible today within the limits; e-mail is not among them while it rests */
  contactable: number;
  /** e-mail rests over the holidays: when it goes again, as ISO; null on an ordinary day */
  mailRestsTill: string | null;
}

export interface NextLeadResult extends OutreachSnapshot {
  status: 'ok' | 'empty' | 'limit';
  lead: Lead | null;
  compose: ComposeResult | null;
  blockedChannels: LeadChannel[];
}

export interface ImportReport {
  file: string;
  imported: number;
  duplicates: number;
  /** duplicates that were merged into the existing lead (status moved forward, empty fields filled, notes appended) */
  updated: number;
  errors: { line: number; message: string }[];
  unknownColumns: string[];
}

export const IMPORT_FIELDS = ['name', 'channel', 'url', 'contact', 'niche', 'city', 'language', 'status', 'notes', 'lastContactOn', 'nextFollowUpOn'] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
/** Which source column feeds which lead field (absent = not imported). */
export type ImportMapping = Partial<Record<ImportField, string>>;
const ImportMappingSchema = z.partialRecord(z.enum(IMPORT_FIELDS), z.string().max(200));

export interface ImportPreview {
  total: number;
  fresh: number;
  duplicates: number;
  /** of the duplicates, how many would be updated */
  updates: number;
  errors: { line: number; message: string }[];
  errorCount: number;
  sample: { name: string; channel: LeadChannel; city: string; url: string; duplicate: boolean }[];
}

/** A picked file waiting for its column mapping. The file itself stays in the main process. */
export interface ImportSession {
  token: string;
  file: string;
  columns: string[];
  mapping: ImportMapping;
  /** first rows, for the mapping step */
  head: Record<string, string>[];
  total: number;
}

export const leadsContract = defineContract('leads', {
  list: query(LeadQuerySchema).returns<{ items: Lead[]; total: number }>(),
  get: query(z.object({ id: zId })).returns<{ lead: Lead; history: OutreachLogEntry[] }>(),
  create: mutation(LeadCreateSchema).returns<Lead>(),
  update: mutation(z.object({ id: zId, patch: LeadPatchSchema })).returns<Lead>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
  /** Bulk: put leads into the outreach queue. */
  enqueue: mutation(z.object({ ids: z.array(zId).min(1).max(1000) })).returns<number>(),
  /** The "Next lead" workflow: picks a lead within today's limits and composes the message. */
  next: query(z.object({ skip: z.array(zId).max(1000).prefault([]) }).prefault({})).returns<NextLeadResult>(),
  compose: query(
    z.object({ leadId: zId, kind: z.enum(SEND_KINDS), templateId: zId.optional(), variantId: zId.optional() }),
  ).returns<ComposeResult>(),
  markSent: mutation(
    z.object({
      leadId: zId,
      kind: z.enum(SEND_KINDS),
      templateId: zId.nullable().prefault(null),
      variantId: zId.nullable().prefault(null),
    }),
  ).returns<Lead>(),
  outreach: query(NoInput).returns<OutreachSnapshot>(),
  /** Checks the e-mail address of one lead (syntax → mail server → the server's answer to RCPT TO; nothing is sent). */
  verifyEmail: mutation(z.object({ id: zId })).returns<Lead>(),
  /** Checks the addresses of the e-mail leads waiting in the queue that have not been checked yet. */
  verifyQueue: mutation(NoInput).returns<VerifyQueueResult>(),
  /**
   * A message came back. Give the text of the bounce (the lead is found by the address in it) and/or the lead and the reason:
   * a dead mailbox puts the address on the do-not-contact list, a spam filter only pauses the lead (write by another channel).
   */
  bounce: mutation(
    z.object({ text: z.string().max(20000).optional(), leadId: zId.optional(), reason: z.enum(BOUNCE_REASONS).optional() }).refine(
      (v) => v.text !== undefined || v.leadId !== undefined,
      { message: 'give the text of the bounce or the lead' },
    ),
  ).returns<BounceResult>(),
  /** Opens the lead's website like a visitor would and writes what is wrong with it into the notes (`finding:` line for the letter). */
  analyzeSite: mutation(z.object({ id: zId, force: z.boolean().optional() })).returns<SiteAnalysis>(),
  /** A deeper look through claude-seo (page checks + AI readiness), kept per lead; about ten seconds. */
  seoAudit: mutation(z.object({ id: zId })).returns<SeoReport>(),
  /** The lead's latest claude-seo report, or null. */
  seoReport: query(z.object({ id: zId })).returns<SeoReport | null>(),
  /** Does the same for the new / queued leads that have a website and have not been looked at yet. */
  analyzeBatch: mutation(NoInput).returns<{ checked: number; withFinding: number; strong: number }>(),
  /** How many of the leads still in play were looked at, and what was found. */
  screenStats: query(NoInput).returns<ScreenStats>(),
  /** What the app is looking at in the background right now (for the tray with progress bars). */
  activity: query(NoInput).returns<LeadWork[]>(),
  /** Sent and answered, by niche, city, channel, template and the strength of the reason. */
  outcomes: query(NoInput).returns<Outcomes>(),
  /** The lead answered "no" (or asked to stop): never write again. */
  optOut: mutation(z.object({ id: zId })).returns<Lead>(),
  /** the message on the second channel (after an auto-reply) was sent by hand; counts against that channel's limit */
  secondSent: mutation(z.object({ id: zId })).returns<Lead>(),
  importCsv: mutation(NoInput).returns<ImportReport | null>(),
  /** Step 1: pick a CSV/JSON file; returns its columns and a guessed mapping. */
  importOpen: command(NoInput).returns<ImportSession | null>(),
  /** Step 2: dry run with the chosen mapping (nothing is written). */
  importPreview: query(z.object({ token: z.string().min(1).max(64), mapping: ImportMappingSchema })).returns<ImportPreview>(),
  /** Step 3: commit. */
  importCommit: mutation(z.object({ token: z.string().min(1).max(64), mapping: ImportMappingSchema })).returns<ImportReport>(),
  /** The file the last wizard import came from (null before the first import). */
  importLinked: query(NoInput).returns<{ file: string } | null>(),
  /** Re-reads the linked file with the saved column mapping and merges it: no dialog, no wizard. */
  importRefresh: mutation(NoInput).returns<ImportReport | null>(),
  exportCsv: command(LeadQuerySchema).returns<{ path: string; count: number } | null>(),
});
