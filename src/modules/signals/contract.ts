import { z } from 'zod';
import { SIGNAL_SOURCES, type SignalSource } from '@shared/domain';
import { SIGNAL_LOG_STATUSES, SIGNAL_MODELS, SIGNAL_PLATFORMS, SIGNAL_SIGNS, type LintIssue, type SignalLogStatus, type SignalModel, type SignalPlatform } from '@shared/signal-log';
import { command, defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId } from '@shared/schemas';
import type { PendingActionDto } from '@shared/types';

export interface Signal {
  id: number;
  source: SignalSource;
  externalId: string | null;
  type: string;
  title: string;
  body: string;
  url: string | null;
  ts: string;
  receivedAt: string;
  read: boolean;
}

export interface SignalLogEntry {
  id: number;
  number: number;
  platform: SignalPlatform;
  thread: string;
  model: SignalModel;
  sign: string;
  text: string;
  photoPath: string;
  status: SignalLogStatus;
  issues: LintIssue[];
  createdAt: string;
  updatedAt: string;
}

const logFields = z.object({
  platform: z.enum(SIGNAL_PLATFORMS),
  thread: z.string().trim().max(60),
  model: z.enum(SIGNAL_MODELS),
  sign: z.enum(SIGNAL_SIGNS),
  text: z.string().max(4000),
  photoPath: z.string().trim().max(500),
  status: z.enum(SIGNAL_LOG_STATUSES),
});
export const SignalLogPatchSchema = logFields.partial();
export const SignalLogCreateSchema = logFields.partial().required({ platform: true });
export type SignalLogInput = z.output<typeof SignalLogCreateSchema>;

export interface SignalsStatus {
  feed: {
    enabled: boolean;
    intervalMin: number;
    origin: string;
    urlSet: boolean;
    tokenSet: boolean;
    lastPollAt: string | null;
    lastError: string | null;
    lastReceived: number;
  };
  webhook: {
    enabled: boolean;
    port: number;
    secretSet: boolean;
    listening: boolean;
    error: string | null;
  };
  discord: { webhookSet: boolean };
  unread: number;
}

export const signalsContract = defineContract('signals', {
  list: query(
    z
      .object({
        unreadOnly: z.boolean().prefault(false),
        source: z.enum(SIGNAL_SOURCES).optional(),
        limit: z.number().int().min(1).max(1000).prefault(300),
      })
      .prefault({}),
  ).returns<{ items: Signal[]; unread: number }>(),
  markRead: mutation(z.union([z.object({ ids: z.array(zId).min(1).max(1000) }), z.object({ all: z.literal(true) })])).returns<number>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
  clearRead: mutation(NoInput).returns<number>(),
  status: query(NoInput).returns<SignalsStatus>(),
  /** Polls the configured feed right now (it is also polled every N minutes). */
  pollNow: command(NoInput).returns<{ received: number; error: string | null }>(),
  /** Queues a Discord message; it is sent only after the user confirms it in the pending list. */
  /** The numbered signal log (001, 002, …). */
  logList: query(NoInput).returns<SignalLogEntry[]>(),
  /** The next number, and a model/sign that keep the rotation rule. */
  logSuggest: query(z.object({ platform: z.enum(SIGNAL_PLATFORMS), thread: z.string().trim().max(60).prefault('') })).returns<{ number: number; model: SignalModel; sign: string; thread: string }>(),
  /** Verdict for a post being edited, before saving. */
  logLint: query(z.object({ number: z.number().int().positive().optional(), platform: z.enum(SIGNAL_PLATFORMS), thread: z.string().trim().max(60).prefault(''), model: z.enum(SIGNAL_MODELS), sign: z.string().max(4) })).returns<LintIssue[]>(),
  logCreate: mutation(SignalLogCreateSchema).returns<SignalLogEntry>(),
  logUpdate: mutation(z.object({ id: zId, patch: SignalLogPatchSchema })).returns<SignalLogEntry>(),
  logRemove: mutation(z.object({ id: zId })).returns<void>(),
  /** Opens a file dialog and returns the chosen path (stored, never read). */
  logPickPhoto: command(NoInput).returns<string | null>(),
  queueDiscord: mutation(z.object({ content: z.string().trim().min(1).max(2000) })).returns<PendingActionDto>(),
});
