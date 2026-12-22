import type { AppContext } from '@main/core/context';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { ownerHour, toDayKey } from '@shared/dates';
import { pluralRu } from '@shared/text';
import { ruleLikeness, rulesContradict } from '@modules/habitat/api';

/**
 * The night sorts each agent's memory (the mechanic «Сон сводит память», 22.12; Letta's sleep-time agents: memory is
 * reorganised while the agent is idle, not in the middle of work). The card used to carry only the twelve newest
 * corrections: three wordings of one mistake took three places, and an older correction fell out and was forgotten.
 * At night, code (no model) folds near copies of the owner's corrections into one line with how often it came back,
 * and keeps up to MEMORY_LINES of them, the most repeated and the newest first. The card reads this memory and, after
 * it, any correction given since the night, word for word. Nothing of the owner's is changed or deleted: the memory is
 * rebuilt from agent_feedback every night.
 */
export const MEMORY_LINES = 15;
export const FOLD_LIKENESS = 0.6;
export const SLEEP_HOURS = { from: 2, to: 6 } as const;

export interface MemoryLine {
  text: string;
  /** how many corrections it stands for */
  count: number;
  /** the newest of them */
  last: string;
}

export interface AgentMemory {
  lines: MemoryLine[];
  /** corrections it was built from */
  sources: number;
  updatedAt: string;
}

/** The corrections folded: near copies (not opposites) are one line, the newest wording kept. Pure. */
export function foldCorrections(notes: readonly { note: string; at: string }[]): MemoryLine[] {
  const lines: MemoryLine[] = [];
  // newest first, so the line keeps the owner's latest wording
  for (const n of [...notes].sort((a, b) => b.at.localeCompare(a.at))) {
    const text = n.note.trim();
    if (!text) continue;
    const twin = lines.find((l) => ruleLikeness(l.text, text) >= FOLD_LIKENESS && !rulesContradict(l.text, text));
    if (twin) twin.count += 1;
    else lines.push({ text, count: 1, last: n.at });
  }
  return lines.sort((a, b) => b.count - a.count || b.last.localeCompare(a.last)).slice(0, MEMORY_LINES);
}

export function memoryOf(db: Db, agentId: number): AgentMemory | null {
  if (!hasTable(db, 'agent_memory')) return null;
  const r = db.prepare('SELECT lines, sources, updated_at AS at FROM agent_memory WHERE agent_id = ?').get(agentId) as { lines: string; sources: number; at: string } | undefined;
  if (!r) return null;
  try {
    return { lines: JSON.parse(r.lines) as MemoryLine[], sources: r.sources, updatedAt: r.at };
  } catch {
    return null;
  }
}

/** One agent's memory rebuilt; what changed against the card's old view (twelve newest). */
export function consolidate(db: Db, agentId: number, at: string): { lines: number; folded: number; back: number } {
  const notes = db.prepare("SELECT note, created_at AS at FROM agent_feedback WHERE agent_id = ? AND verdict = 'bad' AND note <> '' ORDER BY id DESC").all(agentId) as { note: string; at: string }[];
  const lines = foldCorrections(notes);
  db.prepare('INSERT OR REPLACE INTO agent_memory (agent_id, lines, sources, updated_at) VALUES (?, ?, ?, ?)').run(agentId, JSON.stringify(lines), notes.length, at);
  // the old card showed the twelve newest notes; a line none of them carried came back from being forgotten
  const shown = notes.slice(0, 12).map((n) => n.note.trim());
  const back = lines.filter((l) => !shown.some((s) => ruleLikeness(s, l.text) >= FOLD_LIKENESS)).length;
  return { lines: lines.length, folded: notes.length - lines.length, back };
}

/** The night's pass (with the agents' tick): once a night between SLEEP_HOURS, every agent with corrections. */
export function memorySleep(ctx: AppContext, now: Date): { agents: number; folded: number; back: number } | null {
  if (!ctx.settings.get().reverse.mechanics.sleepMemory || !hasTable(ctx.db, 'agent_memory')) return null;
  const h = ownerHour(now);
  const day = toDayKey(now);
  if (h < SLEEP_HOURS.from || h >= SLEEP_HOURS.to || ctx.state.get('memory.sleep.day') === day) return null;
  ctx.state.set('memory.sleep.day', day);
  const agents = ctx.db.prepare("SELECT DISTINCT agent_id AS id FROM agent_feedback WHERE verdict = 'bad' AND note <> ''").all() as { id: number }[];
  const sum = { agents: 0, folded: 0, back: 0 };
  for (const a of agents) {
    const r = consolidate(ctx.db, a.id, now.toISOString());
    sum.agents += 1;
    sum.folded += r.folded;
    sum.back += r.back;
  }
  ctx.activity.add('agents', 'memory.sleep', sum);
  ctx.state.set('memory.sleep.last', JSON.stringify({ day, ...sum }));
  return sum;
}

/**
 * The corrections block of the card: the night's memory, then what the owner said since, word for word; without a
 * memory yet, the twelve newest as before. `lesson` rewrites a correction a later rule replaced (service.ts).
 */
export function correctionsBlock(db: Db, agentId: number, useMemory: boolean, newest: readonly { note: string; created_at: string }[], lesson: (n: string) => string): string[] {
  const mem = useMemory ? memoryOf(db, agentId) : null;
  if (!mem) return newest.map((f) => lesson(f.note));
  const since = (db.prepare("SELECT note FROM agent_feedback WHERE agent_id = ? AND verdict = 'bad' AND note <> '' AND created_at > ? ORDER BY id DESC LIMIT 6").all(agentId, mem.updatedAt) as { note: string }[]).map((r) => r.note.trim());
  const fresh = since.filter((s) => !mem.lines.some((l) => ruleLikeness(l.text, s) >= FOLD_LIKENESS));
  return [...fresh.map(lesson), ...mem.lines.map((l) => `${lesson(l.text)}${l.count > 1 ? ` (указывали ${l.count} ${pluralRu(l.count, 'раз', 'раза', 'раз')})` : ''}`)];
}
