import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId, zSearch } from '@shared/schemas';

export const GIG_STATUSES = ['new', 'saved', 'applied', 'skip'] as const;
export type GigStatus = (typeof GIG_STATUSES)[number];
export type GigKind = 'job' | 'contract' | 'request';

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
}

export interface GigSourceInfo {
  id: string;
  label: string;
  count: number;
  lastOkAt: string | null;
  lastError: string | null;
}

export const GigQuerySchema = z
  .object({
    status: z.enum([...GIG_STATUSES, 'all']).default('new'),
    source: z.string().max(40).optional(),
    q: zSearch.optional(),
    /** also listings that match none of our topics */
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
  /** Reads every feed now. */
  refresh: mutation(NoInput).returns<{ added: number; errors: { source: string; message: string }[] }>(),
});
