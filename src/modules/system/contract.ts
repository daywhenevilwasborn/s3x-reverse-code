import { z } from 'zod';
import { command, defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId } from '@shared/schemas';
import type { AnswerMeta } from '@shared/assistant';

export type { AnswerMeta, TraceEntry } from '@shared/assistant';

export interface ChatEntry {
  id: number;
  conversation: string;
  role: 'user' | 'assistant';
  content: string;
  meta: AnswerMeta | null;
  wrong: boolean;
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  messages: number;
  updatedAt: string;
}

export interface ErrorLogEntry {
  id: number;
  messageId: number | null;
  question: string;
  answer: string;
  comment: string;
  rule: string;
  ruleApplied: boolean;
  createdAt: string;
}

export interface ProviderInfo {
  id: string;
  name: string;
  model: string | null;
  ready: boolean;
  problem: string | null;
}

const zConversation = z.string().regex(/^[a-z0-9-]{4,64}$/, { message: 'invalid' });

export const systemContract = defineContract('system', {
  /** `context` = what the user is looking at (screen and record), so the Eye can answer about it. */
  ask: mutation(
    z.object({
      conversation: zConversation,
      text: z.string().trim().min(1).max(4000),
      context: z.object({ screen: z.string().max(40), id: z.number().int().positive().optional() }).optional(),
    }),
  ).returns<ChatEntry>(),
  /** «Стоп»: aborts the question that is being answered in this conversation. */
  cancel: mutation(z.object({ conversation: zConversation })).returns<{ cancelled: boolean }>(),
  history: query(z.object({ conversation: zConversation })).returns<ChatEntry[]>(),
  conversations: query(NoInput).returns<Conversation[]>(),
  deleteConversation: mutation(z.object({ conversation: zConversation })).returns<void>(),
  /** Marks an answer as wrong; an optional rule is appended to the persona rules. */
  markWrong: mutation(z.object({ messageId: zId, comment: z.string().trim().max(2000).prefault(''), rule: z.string().trim().max(500).prefault('') })).returns<ErrorLogEntry>(),
  errorLog: query(NoInput).returns<ErrorLogEntry[]>(),
  removeErrorEntry: mutation(z.object({ id: zId })).returns<void>(),
  persona: query(NoInput).returns<{ text: string; isDefault: boolean; path: string }>(),
  savePersona: mutation(z.object({ text: z.string().max(50_000) })).returns<{ text: string; isDefault: boolean; path: string }>(),
  resetPersona: mutation(NoInput).returns<{ text: string; isDefault: boolean; path: string }>(),
  provider: query(NoInput).returns<ProviderInfo>(),
  /** Sends one tiny request without tools to check the configured provider. */
  testProvider: command(NoInput).returns<{ ok: boolean; ms: number; model: string | null; error: string | null }>(),
  tools: query(NoInput).returns<{ name: string; description: string; recordType: string }[]>(),
});
