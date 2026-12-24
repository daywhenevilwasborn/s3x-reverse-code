/**
 * Guards for the agent loop (ideas from StarNet's loop-breaker.js and recovery-policy.js, rewritten small):
 *  - LoopBreaker: stops a run that repeats itself without progress (made-up tools, a streak of failures, the same answer again);
 *  - retry ladder with jitter for transient provider failures (so agents sharing one key do not come back on the same tick);
 *  - shrinkMessages: when the context is too long, old tool output is cut back and the call is repeated once.
 * Pure and deterministic: no clock, no randomness (the caller passes the sample).
 */
import type { ChatMessage } from '@main/system/provider';

export interface TurnCall {
  name: string;
  args: string;
  result: string;
}

export type Verdict = { action: 'ok' } | { action: 'warn'; message: string } | { action: 'stop'; message: string };

const LIMITS = { unknownStrikes: 3, sameToolWarn: 2, sameToolStop: 4, repeatWarn: 2, repeatStop: 3 } as const;

const isUnknown = (c: TurnCall): boolean => /unknown tool/i.test(c.result);
const isFailure = (c: TurnCall): boolean => /^\s*\{\s*"error"/.test(c.result) || /"found"\s*:\s*false/.test(c.result.slice(0, 40));

/** Cheap stable digest (FNV-1a), so only a short key per turn is kept. */
export function digest(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16)}:${text.length}`;
}

export class LoopBreaker {
  private strikes = 0;
  private readonly fails = new Map<string, number>();
  private readonly warned = new Set<string>();
  private lastKey = '';
  private repeat = 0;

  /** One model turn's tool calls and what came back. */
  observe(calls: TurnCall[]): Verdict {
    if (calls.length === 0) return { action: 'ok' };
    // (a) a turn made only of tools that do not exist
    if (calls.every(isUnknown)) {
      this.strikes += 1;
      if (this.strikes >= LIMITS.unknownStrikes) return { action: 'stop', message: `${this.strikes} хода подряд — только несуществующие инструменты (${[...new Set(calls.map((c) => c.name))].join(', ')})` };
      return { action: 'warn', message: 'Такого инструмента нет. Используй только те, что в списке, или дай итог по уже известному.' };
    }
    this.strikes = 0;

    // (b) the same tool failing again and again, whatever the arguments
    let verdict: Verdict = { action: 'ok' };
    const failedNow = new Set(calls.filter((c) => isFailure(c)).map((c) => c.name));
    for (const name of new Set(calls.map((c) => c.name))) {
      if (!failedNow.has(name)) {
        this.fails.delete(name);
        this.warned.delete(name);
        continue;
      }
      const n = (this.fails.get(name) ?? 0) + 1;
      this.fails.set(name, n);
      if (n >= LIMITS.sameToolStop) return { action: 'stop', message: `инструмент ${name} не сработал ${n} раз подряд` };
      if (n >= LIMITS.sameToolWarn && !this.warned.has(name)) {
        this.warned.add(name);
        verdict = { action: 'warn', message: `Инструмент ${name} уже ${n} раза вернул ошибку. Не повторяй то же самое: смени подход или дай итог, чего не хватило.` };
      }
    }

    // (c) the same calls with the same answers as the turn before: no progress
    const key = calls
      .map((c) => `${c.name}|${c.args}|${digest(c.result)}`)
      .sort()
      .join('\n');
    this.repeat = key === this.lastKey ? this.repeat + 1 : 1;
    this.lastKey = key;
    if (this.repeat >= LIMITS.repeatStop) return { action: 'stop', message: 'те же вызовы дают тот же ответ — прогресса нет' };
    if (this.repeat >= LIMITS.repeatWarn && verdict.action === 'ok') verdict = { action: 'warn', message: 'Ты повторяешь тот же вызов и получаешь тот же ответ. Хватит: дай итог по тому, что уже знаешь.' };
    return verdict;
  }
}

const RETRY_LADDER_MS = [400, 1200, 4000, 10_000];
const JITTER = 0.2;

/** Errors worth a short wait-and-repeat on the same key (5xx, timeouts, dropped connection). */
export function isTransient(error: string): boolean {
  if (/HTTP (408|425|500|502|503|504|529)\b/.test(error)) return true;
  return /timed? ?out|timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up|network/i.test(error);
}

/** Wait before repeat number `attempt` (0-based), ±20% by the caller's random sample in [0,1]; null when the ladder is over. */
export function retryDelayMs(attempt: number, sample: number, maxAttempts = 2): number | null {
  if (attempt >= maxAttempts || attempt >= RETRY_LADDER_MS.length) return null;
  const base = RETRY_LADDER_MS[attempt]!;
  const u = Math.min(1, Math.max(0, sample));
  return Math.round(base * (1 + JITTER * (2 * u - 1)));
}

/** The provider said the prompt is too long. */
export function isContextOverflow(error: string): boolean {
  return /HTTP 413|context (length|window)|maximum context|too many tokens|prompt is too long|reduce the length|token limit exceeded|string too long/i.test(error);
}

/**
 * How long a request may be for an engine that just refused one of `chars` characters as too long. The refusal names its
 * numbers on most free engines («Limit 8000, Requested 9431»); without them only «shorter than this one» is known.
 */
export function roomAfterRefusal(error: string, chars: number): number {
  const m = /limit\D{0,3}(\d+)\D{1,12}requested\D{0,3}(\d+)/i.exec(error);
  const share = m && Number(m[2]) > 0 ? Math.min(1, Number(m[1]) / Number(m[2])) : 0.9;
  return Math.floor(chars * share * 0.95);
}

/** How much of an old tool answer stays when a talk does not fit an engine: half a page first, then a paragraph. */
export const SHRINK_STEPS = [1800, 500] as const;

/** Cuts old tool output down (the last two messages stay whole). Returns the same array when there was nothing to cut. */
export function shrinkMessages(messages: ChatMessage[], keepChars = 500): ChatMessage[] {
  let changed = false;
  const out = messages.map((m, i) => {
    if (m.role !== 'tool' || i >= messages.length - 2 || m.content.length <= keepChars + 60) return m;
    changed = true;
    return { ...m, content: `${m.content.slice(0, keepChars)}… [обрезано для экономии контекста]` };
  });
  return changed ? out : messages;
}

/**
 * Some free models write their tool calls as TEXT instead of the structured field: Qwen style
 * `<tool_call><function=web_read><parameter=url>…</parameter></function></tool_call>` or Hermes style
 * `<tool_call>{"name": "...", "arguments": {...}}</tool_call>`. Left alone, that text would be stored as the «answer» and
 * the task marked done without any work. Only names of tools this agent really has are taken.
 */
export function textToolCalls(content: string, known: Set<string>): { calls: { id: string; name: string; arguments: string }[]; rest: string } {
  const calls: { id: string; name: string; arguments: string }[] = [];
  const coerce = (v: string): unknown => (/^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v === 'true' ? true : v === 'false' ? false : v);
  for (const m of content.matchAll(/<function=([\w.-]+)>([\s\S]*?)<\/function>/g)) {
    const name = m[1]!;
    if (!known.has(name)) continue;
    const args: Record<string, unknown> = {};
    for (const p of m[2]!.matchAll(/<parameter=([\w.-]+)>\s*([\s\S]*?)\s*<\/parameter>/g)) args[p[1]!] = coerce(p[2]!.trim());
    calls.push({ id: `text-${calls.length + 1}`, name, arguments: JSON.stringify(args) });
  }
  for (const m of content.matchAll(/<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/g)) {
    try {
      const o = JSON.parse(m[1]!) as { name?: unknown; arguments?: unknown; parameters?: unknown };
      const name = typeof o.name === 'string' ? o.name : '';
      if (!known.has(name)) continue;
      const a = o.arguments ?? o.parameters ?? {};
      calls.push({ id: `text-${calls.length + 1}`, name, arguments: typeof a === 'string' ? a : JSON.stringify(a) });
    } catch {
      /* not JSON: not a call */
    }
  }
  const rest = content
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')
    .replace(/<function=[\w.-]+>[\s\S]*?<\/function>/g, '')
    .trim();
  return { calls, rest };
}

/** An «answer» that is really an unfinished tool call (or its leftovers) is not an answer. */
export const looksLikeToolMarkup = (text: string): boolean => /<tool_call>|<function=[\w.-]+>|<\/function>|<parameter=/.test(text);

/** «I go on working, now I open two more pages» is a promise, not a result: short, and all it says is what comes next. */
export const isPromise = (text: string): boolean =>
  text.length < 600 &&
  /продолжаю работу|вызываю инструмент|(?:нужно|надо|осталось) (?:ещё )?(?:открыть|найти|прочитать)|(?:сейчас|теперь|сначала) (?:я )?(?:открою|поищу|прочитаю|проверю|вызову|найду)|\b(?:let me|i will now|i'll now|next,? i(?:'ll| will)) (?:open|search|read|look|check|call|fetch)/i.test(text);


/** A call's identity: its name and its arguments with the keys in order, so the same call written twice compares equal. */
export function callKey(name: string, args: string): string {
  const stable = (v: unknown): string =>
    Array.isArray(v)
      ? `[${v.map(stable).join(',')}]`
      : v && typeof v === 'object'
        ? `{${Object.keys(v as Record<string, unknown>)
            .sort()
            .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
            .join(',')}}`
        : JSON.stringify(v);
  try {
    return `${name}|${stable(args.trim() ? JSON.parse(args) : {})}`;
  } catch {
    return `${name}|${args.replace(/\s+/g, '')}`;
  }
}

/**
 * Calls written as markup INSIDE the data of the task (a page, a letter, a tool result, the task's own text). A model that
 * «calls» one of them copied it from what it read rather than decided it (StarNet loop.js: weak models echo tool
 * markup they saw in file contents or tool output, so executing it would let the data drive the tools). Such a call is
 * refused, whichever engine wrote it: data are never orders. Tool results are JSON, so escaped quotes are undone first.
 */
export function echoedCalls(messages: readonly ChatMessage[], known: ReadonlySet<string>): Set<string> {
  const keys = new Set<string>();
  const names = new Set(known);
  for (const m of messages) {
    if (m.role !== 'tool' && m.role !== 'user') continue;
    const text = m.role === 'tool' ? m.content.replace(/\\"/g, '"').replace(/\\n/g, '\n') : m.content;
    if (!looksLikeToolMarkup(text)) continue;
    for (const c of textToolCalls(text, names).calls) keys.add(callKey(c.name, c.arguments));
  }
  return keys;
}
