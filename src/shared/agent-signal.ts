import type { ToastInput } from './toast';

/** A local Claude session (Llivel or the Eye) telling the owner it finished or needs him. */
export type AgentName = 'llivel' | 'eye';
export type AgentSignalKind = 'done' | 'input';

const TITLES: Record<AgentName, Record<AgentSignalKind, string>> = {
  llivel: { done: 'Лливель закончила', input: 'Лливель ждёт тебя' },
  eye: { done: 'Глаз закончил', input: 'Глаз ждёт тебя' },
};
const META: Record<AgentSignalKind, string> = { done: 'можно читать ответ', input: 'нужен твой ответ или разрешение' };

/**
 * Turns one signal file into a toast. Only the two known fields are read and every word on the
 * card comes from this file, so nothing written into the folder can reach the screen as text.
 */
export function parseAgentSignal(text: string): ToastInput | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const { who, kind } = data as { who?: unknown; kind?: unknown };
  if ((who !== 'llivel' && who !== 'eye') || (kind !== 'done' && kind !== 'input')) return null;
  return { title: TITLES[who][kind], body: META[kind], kind: 'agents', tone: kind === 'done' ? 'ok' : 'info' };
}
