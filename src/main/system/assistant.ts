import type { AnswerMeta, TraceEntry } from '@shared/assistant';
import { toDayKey, toTimeOfDay, weekdayIndex } from '@shared/dates';
import { truncate } from '@shared/text';
import { ru } from '@renderer/i18n/ru';
import type { AppContext } from '../core/context';
import { citableIds, finalizeAnswer, parseToolArguments, truncateToolResult } from './guardrails';
import { buildSystemPrompt, RULES_HEADING, type PersonaStore } from './persona';
import { LLIVEL_PERSONA } from './persona-llivel';
import type { ChatMessage, ChatProvider, ToolCall } from './provider';
import { extractiveSummarizer, FOLD_EVERY, splitHistory, type Summarizer } from './summarize';
import type { ToolContext } from './tool-types';
import { moduleTools, PROPOSE_ACTION, proposeActionSpec, ProposeArgsSchema, toolSpec } from './tools';
import type { UiLanguage } from '@shared/domain';

const ANSWER_LANGUAGE: Record<UiLanguage, string> = {
  ru: '',
  pl: '\n\nJĘZYK: odpowiadaj po polsku, nawet jeśli dane w bazie są po rosyjsku (tytuły zadań możesz streścić po polsku).',
  en: '\n\nLANGUAGE: answer in English, even when the data in the base is in Russian (you may retell task titles in English).',
};

/** Minimal persistence the loop needs (implemented by the system module's ChatStore). */
export interface ConversationStore<Entry extends { id: number; role: 'user' | 'assistant'; content: string }> {
  history(conversation: string, limit?: number): Entry[];
  add(conversation: string, role: 'user' | 'assistant', content: string, meta?: AnswerMeta | null): Entry;
  summary(conversation: string): { summary: string; uptoId: number } | null;
  saveSummary(conversation: string, summary: string, uptoId: number): void;
}

export interface AssistantDeps<Entry extends { id: number; role: 'user' | 'assistant'; content: string }> {
  ctx: AppContext;
  provider: ChatProvider;
  persona: PersonaStore;
  summarizer: Summarizer;
  store: ConversationStore<Entry>;
}

/** Whose words the panel speaks: Llivel for now; the S3X SYSTEM persona file stays for when the system gets a voice. Rules from the error log apply to both. */
export function voiceText(voice: 'llivel' | 'system', systemText: string): string {
  if (voice === 'system') return systemText;
  const at = systemText.indexOf(RULES_HEADING);
  return at >= 0 ? `${LLIVEL_PERSONA.trim()}\n\n${systemText.slice(at)}` : LLIVEL_PERSONA;
}

export const MAX_CALLS_PER_STEP = 6;
export const MAX_PROPOSALS_PER_TURN = 3;

/**
 * One question → one answer.
 *
 * 1. system prompt = persona.md + runtime context (+ summary of messages outside the window)
 * 2. loop (≤ maxSteps): the provider either answers or asks for tools; tool arguments are validated
 *    with zod, tools read through a read-only connection, results are cut to the budget
 * 3. `propose_action` only queues a pending action — nothing is executed without a user click
 * 4. the answer is cleaned (no emojis) and its [type:id] citations are checked against the records
 *    the tools returned in this turn
 */
export async function askAssistant<Entry extends { id: number; role: 'user' | 'assistant'; content: string }>(
  deps: AssistantDeps<Entry>,
  conversation: string,
  text: string,
  context?: { screen: string; id?: number | undefined },
  signal?: AbortSignal,
): Promise<Entry> {
  const { ctx, provider, persona, summarizer, store } = deps;
  const settings = ctx.settings.section('assistant');
  const now = ctx.clock.now();
  const today = toDayKey(now);

  const tools = moduleTools(ctx);
  const byName = new Map(tools.map((t) => [t.name, t]));
  const kinds = ctx.actions.definitions().filter((k) => k.assistant);
  const specs = [...tools.map(toolSpec), ...(kinds.length > 0 ? [proposeActionSpec(kinds)] : [])];

  const { older, recent } = splitHistory(store.history(conversation, 400), settings.historyMessages);
  let summary: string | null = null;
  const lastOlder = older.at(-1);
  if (lastOlder) {
    const existing = store.summary(conversation);
    if (existing && existing.uptoId >= lastOlder.id) summary = existing.summary;
    else if (existing && summarizer.costly && older.filter((e) => e.id > existing.uptoId).length < FOLD_EVERY) {
      // a paid fold is made in batches: until then the messages that just left the window are bridged by the free digest
      const gap = await extractiveSummarizer.summarize(older.filter((e) => e.id > existing.uptoId).map((e) => ({ role: e.role, content: e.content })), null);
      summary = `${existing.summary}
${gap}`.slice(-2400);
    } else {
      summary = await summarizer.summarize(
        older.map((e) => ({ role: e.role, content: e.content })),
        existing?.summary ?? null,
      );
      store.saveSummary(conversation, summary, lastOlder.id);
    }
  }
  store.add(conversation, 'user', text);

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        buildSystemPrompt(voiceText(settings.voice, persona.read().text), { today, weekday: weekdayIndex(today), time: toTimeOfDay(now), tools: specs.map((s) => s.name), summary, focus: context ? `${context.screen}${context.id ? ` #${context.id}` : ''}` : null }) +
        // the interface is in another language (e.g. for a demo): the answer follows it
        ANSWER_LANGUAGE[ctx.settings.get().app.uiLanguage],
    },
    ...recent.map((e) => ({ role: e.role, content: e.content })),
    { role: 'user', content: text },
  ];

  const toolCtx: ToolContext = { db: ctx.readDb, now, today, settings: ctx.settings.get(), userText: text };
  const seen = new Set<string>();
  const trace: TraceEntry[] = [];
  const proposals: number[] = [];

  const runCall = (call: ToolCall): string => {
    let result: unknown;
    let args: unknown = call.arguments;
    let error: string | null = null;
    let records: string[] = [];
    if (call.name === PROPOSE_ACTION) {
      const parsed = parseToolArguments(ProposeArgsSchema, call.arguments);
      if (!parsed.ok) error = parsed.error;
      else if (proposals.length >= MAX_PROPOSALS_PER_TURN) error = `at most ${MAX_PROPOSALS_PER_TURN} proposals per question`;
      else {
        args = parsed.args;
        try {
          const action = ctx.actions.propose({ kind: parsed.args.kind, payload: parsed.args.payload, source: 'assistant', note: parsed.args.reason ?? '' });
          proposals.push(action.id);
          records = [`action:${action.id}`];
          result = { proposed: true, action_id: action.id, title: action.title, status: action.status === 'done' ? 'done_automatically' : 'pending_user_confirmation' };
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
      }
      if (error) result = { proposed: false, error };
    } else {
      const tool = byName.get(call.name);
      if (!tool) error = `unknown tool "${call.name}"`;
      else {
        const parsed = parseToolArguments(tool.args, call.arguments);
        if (!parsed.ok) error = parsed.error;
        else {
          args = parsed.args;
          try {
            result = tool.run(parsed.args, toolCtx);
            records = citableIds(tool, result).map((id) => `${tool.recordType}:${id}`);
          } catch (e) {
            error = e instanceof Error ? e.message : String(e);
          }
        }
      }
      if (error) result = { error };
    }
    for (const record of records) seen.add(record);
    const { json, truncated } = truncateToolResult(result, settings.toolResultBudget);
    trace.push({ tool: call.name, args, ok: error === null, error, chars: json.length, truncated, records });
    return json;
  };

  let answer: string | null = null;
  let steps = 0;
  let model = provider.model;
  let failure: string | null = null;
  try {
    while (steps < settings.maxSteps) {
      steps += 1;
      if (signal?.aborted) throw new Error('cancelled');
      const response = await provider.chat({ messages, tools: specs, temperature: settings.temperature, ...(signal ? { signal } : {}) });
      model = response.model ?? model;
      const calls = response.message.toolCalls.slice(0, MAX_CALLS_PER_STEP);
      if (calls.length === 0) {
        answer = response.message.content;
        break;
      }
      messages.push({ role: 'assistant', content: response.message.content, toolCalls: calls });
      for (const call of calls) messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: runCall(call) });
    }
    if (answer === null) {
      // the step budget is spent: one more request without tools forces a final answer
      answer = (await provider.chat({ messages, temperature: settings.temperature, ...(signal ? { signal } : {}) })).message.content;
    }
  } catch (error) {
    if (signal?.aborted) {
      answer = '> отменено';
    } else {
      failure = truncate(error instanceof Error ? error.message : String(error), 300);
      answer = ru.systemMain.providerError(failure);
    }
  }

  const { text: finalText, check } = finalizeAnswer(answer ?? '', seen);
  const meta: AnswerMeta = { provider: provider.id, model, steps, trace, citations: check.citations, unverified: check.unverified, proposals, error: failure };
  return store.add(conversation, 'assistant', finalText, meta);
}
