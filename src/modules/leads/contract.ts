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
import { zDayKey, zId, zSearch, zTitle, zUrlOrEmpty } from '@shared/schemas';
import { BOUNCE_REASONS, type BounceReason, type EmailState } from '@shared/email';
import type { OutreachMeter } from '@shared/types';
import type { SiteProblem } from './site-check';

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

export const LEAD_SORTS = ['updated', 'created', 'name', 'nextFollowUp'] as const;

export const LeadQuerySchema = z
  .object({
    q: zSearch.optional(),
    statuses: z.array(z.enum(LEAD_STATUSES)).max(8).optional(),
    channels: z.array(z.enum(LEAD_CHANNELS)).max(5).optional(),
    /** only leads whose follow-up is due today or overdue */
    dueOnly: z.boolean().optional(),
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
}

export interface SiteAnalysis {
  lead: Lead;
  problems: SiteProblem[];
  /** the clause that continues "I came across {name} and …" (empty when nothing was found) */
  finding: string;
  builder: string | null;
  year: number | null;
}

export interface VerifyQueueResult {
  checked: number;
  results: { id: number; name: string; state: EmailState }[];
}

export interface OutreachSnapshot {
  meters: OutreachMeter[];
  followUpsDue: number;
  queued: number;
  /** contacts still possible today within the limits */
  contactable: number;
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
  /** Does the same for the new / queued leads that have a website and have not been looked at yet. */
  analyzeBatch: mutation(NoInput).returns<{ checked: number; withFinding: number }>(),
  /** The lead answered "no" (or asked to stop): never write again. */
  optOut: mutation(z.object({ id: zId })).returns<Lead>(),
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
