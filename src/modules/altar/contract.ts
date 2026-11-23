import { z } from 'zod';
import { command, defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zHttpUrl, zId, zTitle } from '@shared/schemas';

export const ALTAR_KINDS = ['product', 'video', 'clip', 'post', 'design', 'other'] as const;
export type AltarKind = (typeof ALTAR_KINDS)[number];
export const ALTAR_STATUSES = ['waiting', 'approved', 'rejected', 'redo', 'published'] as const;
export type AltarStatus = (typeof ALTAR_STATUSES)[number];

/** One piece of finished work on the altar. */
export interface AltarItem {
  id: number;
  kind: AltarKind;
  pipeline: string;
  niche: string;
  title: string;
  body: string;
  files: string[];
  /** price in whole units with cents, null when it is not for sale (a clip, a post) */
  price: number | null;
  currency: string;
  agentId: number | null;
  agentName: string | null;
  taskId: number | null;
  status: AltarStatus;
  /** the owner's remark (why no, what to redo) */
  note: string;
  url: string;
  createdAt: string;
  decidedAt: string | null;
  publishedAt: string | null;
}

/**
 * Everything that waits for the owner's yes, from every corner of REVERSE: the altar's own work, letters held for a
 * look, the agents' ideas and the Eye's actions. The altar only shows them; a decision on a letter, an idea or an
 * action goes through that module's own call, so its rules (fingerprints, confirmations) stay where they are.
 */
export interface AltarEntry {
  source: 'altar' | 'letter' | 'proposal' | 'action';
  id: number;
  kind: AltarKind | 'letter' | 'idea' | 'lesson' | 'question' | 'action';
  /** a question of an agent: the options it gives (the answer resumes its task) */
  options?: string[];
  title: string;
  preview: string;
  niche: string;
  pipeline: string;
  agent: string | null;
  /** remarks of the checks (a held letter's issues) */
  issues: string[];
  status: AltarStatus;
  createdAt: string;
}

export interface AltarBoard {
  entries: AltarEntry[];
  counts: { altar: number; letter: number; proposal: number; action: number };
  /** approved altar work that still has to go out */
  toPublish: AltarItem[];
}

export interface AltarNicheStat {
  niche: string;
  pipeline: string;
  waiting: number;
  approved: number;
  published: number;
  rejected: number;
  redo: number;
}

export const AltarSubmitSchema = z.object({
  kind: z.enum(ALTAR_KINDS),
  pipeline: z.string().trim().toLowerCase().max(40).prefault(''),
  niche: z.string().trim().toLowerCase().max(60).prefault(''),
  title: zTitle,
  body: z.string().max(20_000).prefault(''),
  files: z.array(z.string().trim().min(1).max(500)).max(12).prefault([]),
  price: z.number().min(0).max(100_000).nullable().prefault(null),
  currency: z.string().trim().toUpperCase().max(3).prefault(''),
});
export type AltarSubmit = z.output<typeof AltarSubmitSchema>;

export const AltarReviseSchema = AltarSubmitSchema.pick({ title: true, body: true, files: true, price: true, niche: true, pipeline: true }).partial();
export type AltarRevise = z.output<typeof AltarReviseSchema>;

export const altarContract = defineContract('altar', {
  board: query(NoInput).returns<AltarBoard>(),
  list: query(z.object({ status: z.enum(ALTAR_STATUSES).optional(), niche: z.string().max(60).optional() }).prefault({})).returns<AltarItem[]>(),
  get: query(z.object({ id: zId })).returns<AltarItem>(),
  stats: query(NoInput).returns<AltarNicheStat[]>(),
  /** the owner can put work on the altar too (something made by hand) */
  submit: mutation(AltarSubmitSchema).returns<AltarItem>(),
  revise: mutation(z.object({ id: zId, patch: AltarReviseSchema })).returns<AltarItem>(),
  /** yes / no / redo; redo sends the work back to the agent that made it, with the remark */
  decide: mutation(z.object({ id: zId, verdict: z.enum(['approve', 'reject', 'redo']), note: z.string().trim().max(2000).prefault('') })).returns<AltarItem>(),
  /** opens one of the work's files in its own program (only files listed on the item) */
  openFile: command(z.object({ id: zId, index: z.number().int().min(0).max(11) })).returns<void>(),
  /** the approved work went out: where it lives now */
  published: mutation(z.object({ id: zId, url: z.union([z.literal(''), zHttpUrl]).prefault('') })).returns<AltarItem>(),
});
