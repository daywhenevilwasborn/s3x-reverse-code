import { z } from 'zod';
import type { DayKey } from '@shared/dates';
import { CONTENT_PLATFORMS, CONTENT_STATUSES, type ContentPlatform, type ContentStatus } from '@shared/domain';
import { command, defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zDayKey, zId, zSearch, zTime, zTitle } from '@shared/schemas';

export interface ContentPost {
  id: number;
  title: string;
  platform: ContentPlatform;
  status: ContentStatus;
  plannedOn: DayKey | null;
  plannedTime: string | null;
  postedAt: string | null;
  /** Absolute paths of attached local files (picked through a dialog). */
  files: string[];
  notes: string;
  /** User-managed running number of the brand's "signals". */
  signalNumber: number | null;
  createdAt: string;
  updatedAt: string;
}

const postFields = z.object({
  title: zTitle,
  platform: z.enum(CONTENT_PLATFORMS),
  status: z.enum(CONTENT_STATUSES),
  plannedOn: zDayKey.nullable(),
  plannedTime: zTime.nullable(),
  notes: z.string().max(10000),
  signalNumber: z.number().int().min(0).max(1_000_000).nullable(),
});
export const PostPatchSchema = postFields.partial();
export const PostCreateSchema = postFields.partial().required({ title: true, platform: true });
export type PostPatch = z.output<typeof PostPatchSchema>;
export type PostCreate = z.output<typeof PostCreateSchema>;

export const PostQuerySchema = z
  .object({
    from: zDayKey.optional(),
    to: zDayKey.optional(),
    platforms: z.array(z.enum(CONTENT_PLATFORMS)).max(5).optional(),
    statuses: z.array(z.enum(CONTENT_STATUSES)).max(4).optional(),
    q: zSearch.optional(),
    /** include posts without a planned date */
    unscheduled: z.boolean().prefault(true),
  })
  .prefault({});
export type PostQuery = z.output<typeof PostQuerySchema>;

const fileRef = z.object({ id: zId, index: z.number().int().min(0).max(99) });

export const contentContract = defineContract('content', {
  list: query(PostQuerySchema).returns<ContentPost[]>(),
  get: query(z.object({ id: zId })).returns<ContentPost>(),
  create: mutation(PostCreateSchema).returns<ContentPost>(),
  update: mutation(z.object({ id: zId, patch: PostPatchSchema })).returns<ContentPost>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
  /** Opens a file dialog in the main process and attaches the chosen files. */
  attachFiles: mutation(z.object({ id: zId })).returns<ContentPost>(),
  detachFile: mutation(fileRef).returns<ContentPost>(),
  /** Files are addressed by index, so the renderer can never open an arbitrary path. */
  openFile: command(fileRef).returns<void>(),
  revealFile: command(fileRef).returns<void>(),
  nextSignalNumber: query(NoInput).returns<number>(),
});
