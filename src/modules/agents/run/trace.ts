import type { AgentEvent, TraceMeta } from '../contract';

/** A row of agent_events joined with the agents' names. */
export interface EventRow {
  id: number;
  task_id: number | null;
  agent_id: number;
  peer_id: number | null;
  kind: string;
  text: string;
  created_at: string;
  agent_name: string;
  peer_name: string | null;
  meta?: string | null;
}

const ARGS_MAX = 800;
const RESULT_MAX = 2400;

/** The step's data as stored: long arguments and results are cut, so one chatty tool cannot bloat the base. */
export function packMeta(meta: TraceMeta): string {
  const m: TraceMeta = { ...meta };
  if (m.args && m.args.length > ARGS_MAX) m.args = `${m.args.slice(0, ARGS_MAX)}…`;
  if (m.result && m.result.length > RESULT_MAX) m.result = `${m.result.slice(0, RESULT_MAX)}…`;
  if (typeof m.ms === 'number') m.ms = Math.max(0, Math.round(m.ms));
  return JSON.stringify(m);
}

function unpack(raw: string | null | undefined): TraceMeta | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' ? (v as TraceMeta) : null;
  } catch {
    return null;
  }
}

/** A tool line written before the journal had data: «name(args) → result». */
const OLD_TOOL = /^([a-z][a-z0-9_]*)\((.*)\) → ([\s\S]*)$/;

/** Older steps have only text: the tool's name, arguments and result are read back out of it. */
export function metaOf(kind: string, text: string, raw: string | null | undefined): TraceMeta | null {
  const meta = unpack(raw);
  if (meta) return meta;
  if (kind !== 'tool') return null;
  const m = OLD_TOOL.exec(text);
  if (!m) return null;
  const [, tool = '', args = '', result = ''] = m;
  return { tool, args, result, ok: !result.startsWith('{"error"') };
}

export function eventOf(r: EventRow): AgentEvent {
  return {
    id: r.id,
    taskId: r.task_id,
    agentId: r.agent_id,
    agentName: r.agent_name,
    peerId: r.peer_id,
    peerName: r.peer_name,
    kind: r.kind,
    text: r.text,
    at: r.created_at,
    meta: metaOf(r.kind, r.text, r.meta),
  };
}

/** Did the tool answer with an error? Results are JSON; a top-level «error» key means it failed. */
export function toolFailed(json: string): boolean {
  try {
    const v = JSON.parse(json) as unknown;
    return !!v && typeof v === 'object' && !Array.isArray(v) && 'error' in v && (v as { error: unknown }).error != null;
  } catch {
    return false;
  }
}

export interface TraceSummary {
  /** answers from engines */
  calls: number;
  tools: number;
  failed: number;
  waits: number;
  tokens: number;
  /** from the first to the last event, in ms */
  span: number;
  /** time inside engines and tools, where it was measured */
  engineMs: number;
  toolMs: number;
}

export function summarize(events: AgentEvent[]): TraceSummary {
  const s: TraceSummary = { calls: 0, tools: 0, failed: 0, waits: 0, tokens: 0, span: 0, engineMs: 0, toolMs: 0 };
  for (const e of events) {
    const m = e.meta;
    if (e.kind === 'engine' && m?.engine) {
      s.calls += 1;
      s.tokens += m.tokens ?? 0;
      s.engineMs += m.ms ?? 0;
    } else if (e.kind === 'tool') {
      s.tools += 1;
      if (m?.ok === false) s.failed += 1;
      s.toolMs += m?.ms ?? 0;
    } else if (e.kind === 'wait') s.waits += 1;
    else if (e.kind === 'error') s.failed += 1;
  }
  if (events.length > 1) s.span = Math.max(0, new Date(events[events.length - 1]!.at).getTime() - new Date(events[0]!.at).getTime());
  return s;
}

/** Tools whose call leaves something behind (a brief, a card, a task for another agent); the rest only read. */
const LEAVES_WORK: Record<string, string> = {
  fo_run: 'проверки ИИ по фирмам',
  fo_ask: 'вопросы ИИ по фирмам',
  fo_brief: 'шпаргалки к звонкам',
  fo_flag: 'отметки на фирмах',
  altar_submit: 'работы на Алтарь',
  market_add: 'записи в «Рынок»',
  office_handoff: 'задачи другим агентам',
};

/**
 * The report of a run whose model fell silent after its work was done: what the tools left behind, counted. The call
 * coach had every brief saved and the task stood «failed» three times, because the last message was empty. Null = the
 * tools changed nothing, so silence is a failure.
 */
export function workLeft(done: readonly string[]): string | null {
  const lines = Object.entries(LEAVES_WORK)
    .map(([tool, what]) => ({ what, n: done.filter((x) => x === tool).length }))
    .filter((x) => x.n > 0)
    .map((x) => `- ${x.what}: ${x.n}`);
  return lines.length ? `Работа сделана инструментами, итог словами модель не написала:\n${lines.join('\n')}` : null;
}
