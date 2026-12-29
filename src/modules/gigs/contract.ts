import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId, zSearch } from '@shared/schemas';

export const GIG_STATUSES = ['new', 'saved', 'applied', 'skip'] as const;
export type GigStatus = (typeof GIG_STATUSES)[number];
export type GigKind = 'job' | 'contract' | 'request';

/** What a terminal thought of an order it read in full, and what the owner answered. */
export interface GigVerdict {
  fit: boolean;
  why: string;
  /** what we would ask, zł and days */
  price: number | null;
  days: number | null;
  judgedAt: string;
  answer: '' | 'yes' | 'no';
  answerWhy: string;
  answeredAt: string | null;
}

export interface GigVerdictStats {
  judged: number;
  fit: number;
  yes: number;
  no: number;
  /** suits us, and the owner has not answered yet */
  waiting: number;
  sent: number;
  replied: number;
}

/** One order as a terminal read it on its board. */
export const JudgedOrderSchema = z.object({
  url: z.url({ protocol: /^https?$/ }).max(500).describe('address of the order on its board'),
  title: z.string().trim().min(1).max(200),
  company: z.string().trim().max(120).default('').describe('the client as the board shows it'),
  budget: z.string().trim().max(80).default(''),
  summary: z.string().trim().max(1500).default('').describe('what the client wants, in your own words, in Russian'),
  offers: z.number().int().min(0).max(5000).optional().describe('offers already sent by others'),
  postedAt: z.iso.datetime({ offset: true }).optional().describe('when the order appeared, if the board says'),
  fit: z.boolean().describe('does it suit us'),
  why: z.string().trim().min(1).max(500).describe('why it suits us or not, one line in Russian'),
  price: z.number().int().min(0).max(1_000_000).optional().describe('our price, zł'),
  days: z.number().int().min(1).max(365).optional(),
});
export type JudgedOrder = z.output<typeof JudgedOrderSchema>;

export interface Gig {
  id: number;
  source: string;
  title: string;
  company: string;
  url: string;
  budget: string;
  summary: string;
  /** `request` = someone asks for work to be done; `contract` = a project/freelance listing; `job` = a position */
  kind: GigKind;
  /** how many of our topics (sites, design, 3D, automation…) the listing mentions */
  score: number;
  status: GigStatus;
  postedAt: string | null;
  fetchedAt: string;
  /** offers already sent by others (null where the board does not say) */
  offers: number | null;
  category: string;
  /** our offer for this order, when we sent one */
  bid: { id: number; status: string } | null;
  /** null while nobody read the order in full */
  verdict: GigVerdict | null;
}

export interface GigSourceInfo {
  id: string;
  label: string;
  count: number;
  lastOkAt: string | null;
  lastError: string | null;
}

export interface OfferDraftInfo {
  kind: 'site' | 'shop' | 'logo' | 'automation' | 'other';
  text: string;
  price: number;
  days: number;
  todo: string[];
  /** offers we already sent on Useme this calendar month (the free account has a monthly limit) */
  sentThisMonth: number;
}

export const GigQuerySchema = z
  .object({
    status: z.enum([...GIG_STATUSES, 'all']).default('new'),
    source: z.string().max(40).optional(),
    q: zSearch.optional(),
    /** only orders a terminal read in full, whatever their status */
    judged: z.boolean().default(false),
    /** also listings that match none of our topics, and positions (we take orders, not employment) */
    everything: z.boolean().default(false),
    /** hide listings older than this */
    maxAgeDays: z.number().int().min(1).max(365).default(30),
    /** `match` = best match first, `fresh` = newest first */
    sort: z.enum(['match', 'fresh']).default('match'),
    limit: z.number().int().min(1).max(500).default(200),
  })
  .prefault({});
export type GigQuery = z.output<typeof GigQuerySchema>;

export const gigsContract = defineContract('gigs', {
  list: query(GigQuerySchema).returns<Gig[]>(),
  sources: query(NoInput).returns<GigSourceInfo[]>(),
  setStatus: mutation(z.object({ id: zId, status: z.enum(GIG_STATUSES) })).returns<Gig>(),
  /** A first draft of the offer text, price and term for an order; the owner edits and sends it himself. */
  draft: query(z.object({ id: zId })).returns<OfferDraftInfo>(),
  /** The owner sent the offer on the board: records it in Bids and marks the order as applied. */
  apply: mutation(z.object({ id: zId, price: z.number().min(0).max(10_000_000), days: z.number().int().min(1).max(365), notes: z.string().max(3000).default('') })).returns<{ bidId: number }>(),
  /** The owner's yes or no on a judged order: an example for the next ones. */
  answer: mutation(z.object({ id: zId, answer: z.enum(['yes', 'no']), why: z.string().trim().max(400).default('') })).returns<Gig>(),
  verdicts: query(NoInput).returns<GigVerdictStats>(),
  /** Reads every feed now. */
  refresh: mutation(NoInput).returns<{ added: number; errors: { source: string; message: string }[] }>(),
});

/** The last error of a Reddit board while the owner has not entered the app key: a missing key, not a broken feed. */
export const NO_REDDIT_KEY = 'нужен ключ Reddit: Настройки → Секреты → «Приложение Reddit»';
