import type { z } from 'zod';
import { stripEmoji, truncate } from '@shared/text';
import type { AssistantTool } from './tool-types';

/**
 * Guardrails around the model: argument validation, result budgets, citation checks and output
 * clean-up. All pure, all tested.
 */
export const UNKNOWN_ANSWER = '> не знаю. в базе нет данных.';
export const CITATION_RE = /\[(lead|task|project|note|post|signal|template|action|client):(\d+)\]/g;

export function extractCitations(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(CITATION_RE)) out.add(`${m[1]}:${m[2]}`);
  return [...out];
}

export type ParsedArgs<A> = { ok: true; args: A } | { ok: false; error: string };

/** Parses the model's JSON arguments and validates them with the tool's zod schema. */
export function parseToolArguments<A>(schema: z.ZodType<A>, raw: string): ParsedArgs<A> {
  let json: unknown;
  try {
    json = raw.trim() === '' ? {} : JSON.parse(raw);
  } catch {
    return { ok: false, error: 'arguments are not valid JSON' };
  }
  const parsed = schema.safeParse(json);
  if (parsed.success) return { ok: true, args: parsed.data };
  const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
  return { ok: false, error: truncate(`invalid arguments: ${issues}`, 400) };
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function longestArray(node: Json, best: { ref: Json[] | null; size: number }): void {
  if (Array.isArray(node)) {
    if (node.length > best.size) {
      best.ref = node;
      best.size = node.length;
    }
    for (const item of node) longestArray(item, best);
  } else if (node && typeof node === 'object') {
    for (const value of Object.values(node)) longestArray(value, best);
  }
}

function shortenStrings(node: Json, max: number): Json {
  if (typeof node === 'string') return truncate(node, max);
  if (Array.isArray(node)) return node.map((n) => shortenStrings(n, max));
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, shortenStrings(v, max)]));
  return node;
}

/** The longest text anywhere in the value, with the place it is written back to. */
function longestText(node: Json, put: (v: string) => void, best: { text: string; put: (v: string) => void }): void {
  if (typeof node === 'string') {
    if (node.length > best.text.length) {
      best.text = node;
      best.put = put;
    }
  } else if (Array.isArray(node)) node.forEach((v, i) => longestText(v, (x) => (node[i] = x), best));
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) longestText(v, (x) => (node[k] = x), best);
}

/**
 * Serialises a tool result within `budget` characters and keeps it valid JSON. When most of it is one text (a page, a
 * file, a note), that text loses only its end, and `_text_cut_at` says how much of it is here: until 24.12 it was cut to
 * 400 characters, so an agent that «read» a page had its first paragraph. Otherwise it halves the longest arrays, then
 * shortens long strings, then falls back to a preview. Omitted items are reported.
 */
export function truncateToolResult(value: unknown, budget: number): { json: string; truncated: boolean } {
  const full = JSON.stringify(value) ?? 'null';
  if (full.length <= budget) return { json: full, truncated: false };

  const whole = { value: JSON.parse(full) as Json };
  const best: { text: string; put: (v: string) => void } = { text: '', put: () => undefined };
  longestText(whole.value, (x) => (whole.value = x), best);
  if (best.text.length > full.length / 2) {
    const show = (keep: number): string => {
      best.put(`${best.text.slice(0, keep)}…`);
      const v = whole.value;
      return JSON.stringify(v && typeof v === 'object' && !Array.isArray(v) ? { ...v, _text_cut_at: keep } : { text: v, _text_cut_at: keep });
    };
    // the most that fits: quotes and line ends take two characters in JSON, so the length is searched for, not counted
    let keep = 0;
    for (let lo = 100, hi = Math.min(best.text.length, budget); lo <= hi; ) {
      const mid = (lo + hi) >> 1;
      if (show(mid).length <= budget) {
        keep = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (keep) return { json: show(keep), truncated: true };
  }

  let data = JSON.parse(full) as Json;
  let omitted = 0;
  const wrap = (): Json => (data && typeof data === 'object' && !Array.isArray(data) ? { ...data, _omitted_items: omitted } : { items: data, _omitted_items: omitted });
  let json = JSON.stringify(wrap());
  for (let i = 0; i < 40 && json.length > budget; i += 1) {
    const best: { ref: Json[] | null; size: number } = { ref: null, size: 1 };
    longestArray(data, best);
    if (!best.ref) break;
    const keep = Math.max(1, Math.floor(best.ref.length / 2));
    omitted += best.ref.length - keep;
    best.ref.splice(keep);
    json = JSON.stringify(wrap());
  }
  for (const max of [400, 160, 60]) {
    if (json.length <= budget) break;
    data = shortenStrings(data, max);
    json = JSON.stringify(wrap());
  }
  if (json.length > budget) json = JSON.stringify({ _truncated: true, preview: full.slice(0, Math.max(0, budget - 40)) });
  return { json, truncated: true };
}

const idOf = (v: unknown): number | null => {
  const id = v && typeof v === 'object' ? (v as { id?: unknown }).id : undefined;
  return typeof id === 'number' && Number.isInteger(id) ? id : null;
};

/** Record ids an answer may cite after a tool call (see AssistantTool.cites). */
export function citableIds(tool: Pick<AssistantTool, 'cites'>, result: unknown): number[] {
  if (tool.cites) return tool.cites(result);
  const ids: number[] = [];
  const take = (v: unknown) => {
    const id = idOf(v);
    if (id !== null) ids.push(id);
  };
  if (Array.isArray(result)) result.forEach(take);
  else if (result && typeof result === 'object') {
    take(result);
    for (const value of Object.values(result)) if (Array.isArray(value)) value.forEach(take);
  }
  return ids;
}

export interface AnswerCheck {
  citations: string[];
  /** Citations of records that no tool returned during this turn. */
  unverified: string[];
  hadEmoji: boolean;
}

/** Cleans the final answer (no emojis, bounded length) and checks its citations. */
export function finalizeAnswer(raw: string, seen: ReadonlySet<string>): { text: string; check: AnswerCheck } {
  const noEmoji = stripEmoji(raw);
  const text = truncate(noEmoji.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), 6000) || UNKNOWN_ANSWER;
  const citations = extractCitations(text);
  return { text, check: { citations, unverified: citations.filter((c) => !seen.has(c)), hadEmoji: noEmoji !== raw } };
}
