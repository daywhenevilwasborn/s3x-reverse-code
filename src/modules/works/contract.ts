import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId, zTitle, zUrlOrEmpty } from '@shared/schemas';

/** site = a portfolio demo, tool = something that works, sample = made for one order, service = our own pages, old = not shown any more */
export const WORK_TYPES = ['site', 'tool', 'sample', 'service', 'old'] as const;
export type WorkType = (typeof WORK_TYPES)[number];
/** Cloudflare's limit of Pages projects on one account (developers.cloudflare.com/pages/platform/limits) */
export const PAGES_LIMIT = 100;

export type CoverState = 'none' | 'missing' | 'ok' | 'ratio';

export interface Work {
  id: number;
  slug: string;
  name: string;
  url: string;
  niche: string;
  kind: WorkType;
  /** what the page proves to a client */
  shows: string;
  /** the project folder on this computer (what the gate checks before a deploy) */
  folder: string;
  /** the 16:9 picture shown on the platforms */
  cover: string;
  usemeTitle: string;
  descPl: string;
  descEn: string;
  notes: string;
  /** the picture file exists and is 16:9 */
  coverState: CoverState;
  /** the work's address is written in the hub's list (null when the hub file cannot be read) */
  inHub: boolean | null;
  /** the work is listed on the public Useme profile as of the last comparison */
  onUseme: boolean | null;
  usemeAt: string | null;
  live: { ok: boolean; status: number; ms: number; at: string } | null;
  quality: { score: number; at: string } | null;
  gate: { ok: boolean; score: number; at: string; problems: string[] } | null;
  /** the title or the descriptions do not fit a platform's limits (50 / 250 characters) */
  limits: string[];
}

export const GATE_MIN_SCORE = 75;
export const USEME_TITLE_MAX = 50;
export const USEME_DESC_MAX = 250;

const fields = z.object({
  slug: z.string().trim().min(2).max(40).regex(/^[a-z0-9-]+$/, 'только a-z, цифры и дефис'),
  name: zTitle,
  url: zUrlOrEmpty,
  niche: z.string().trim().max(120),
  kind: z.enum(WORK_TYPES),
  shows: z.string().trim().max(400),
  folder: z.string().trim().max(400),
  cover: z.string().trim().max(400),
  usemeTitle: z.string().trim().max(120),
  descPl: z.string().max(1000),
  descEn: z.string().max(1000),
  notes: z.string().max(3000),
});
export const WorkCreateSchema = fields.partial().required({ slug: true, name: true });
export const WorkPatchSchema = fields.partial();
export type WorkCreate = z.output<typeof WorkCreateSchema>;
export type WorkPatch = z.output<typeof WorkPatchSchema>;

export interface GateResult {
  ok: boolean;
  score: number;
  problems: string[];
  reportId: number;
}

export interface UsemeSync {
  at: string;
  /** works whose address is on the profile */
  listed: string[];
  /** works that are not on the profile */
  missing: string[];
  /** addresses on the profile that are not in the list */
  extra: string[];
}

export const worksContract = defineContract('works', {
  list: query(NoInput).returns<Work[]>(),
  create: mutation(WorkCreateSchema).returns<Work>(),
  update: mutation(z.object({ id: zId, patch: WorkPatchSchema })).returns<Work>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
  /** Opens the address (one work or all) and records whether it answers and how fast. */
  checkLive: mutation(z.object({ id: zId.optional() }).prefault({})).returns<Work[]>(),
  /** Quality check of the live address, the score is kept on the work. */
  audit: mutation(z.object({ id: zId })).returns<Work>(),
  /** The check before a deploy: the project folder must have no serious findings and a score of at least GATE_MIN_SCORE. */
  gate: mutation(z.object({ id: zId })).returns<GateResult>(),
  /** Reads the public Useme profile and says which works are listed there. */
  syncUseme: mutation(NoInput).returns<UsemeSync>(),
  /** Writes covers and texts for the platform forms into a folder on the Desktop. */
  exportPack: mutation(NoInput).returns<{ dir: string; count: number }>(),
});
