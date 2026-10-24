import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId } from '@shared/schemas';

export type FinderJobStatus = 'queued' | 'running' | 'done' | 'cancelled' | 'error';

/** One search task: some cities × some niches. Runs in the background while the rest of the app is used. */
export interface FinderJob {
  id: number;
  label: string;
  status: FinderJobStatus;
  /** finished (city, niche) pairs / all of them */
  cellsDone: number;
  cellsTotal: number;
  /** what is being looked at right now */
  current: string;
  /** places checked and worth a message */
  found: number;
  /** leads actually added (new ones; known ones are skipped) */
  added: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export const FinderStartSchema = z.object({
  /** "Austin, TX" — keys from the catalog */
  cities: z.array(z.string().max(60)).min(1).max(40),
  niches: z.array(z.string().max(30)).min(1).max(15),
  /** how many of the best places to take from each (city, niche) */
  perCell: z.number().int().min(1).max(30).prefault(10),
});
export type FinderStart = z.output<typeof FinderStartSchema>;

export const finderContract = defineContract('finder', {
  start: mutation(FinderStartSchema).returns<FinderJob>(),
  jobs: query(NoInput).returns<FinderJob[]>(),
  cancel: mutation(z.object({ id: zId })).returns<void>(),
  /** Forgets finished tasks. */
  clear: mutation(NoInput).returns<void>(),
  /** How many leads the app already has per state (from the city suffix, "Austin, TX"). */
  coverage: query(NoInput).returns<Record<string, number>>(),
});
