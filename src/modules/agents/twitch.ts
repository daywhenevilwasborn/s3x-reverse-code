import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The Twitch clip workers (Охотник, Монтажёр, Доставка) live outside REVERSE, in their own folder (D:\twitch-clips,
 * Python, run by the Windows scheduler). REVERSE only shows them, in their own column, so the office can tell them
 * apart from its own agents at a glance (Lelouch, 06.11). Read-only: nothing here starts or changes them.
 */
export const TWITCH_DIR = process.env.TWITCH_CLIPS_DIR || 'D:/twitch-clips';

export interface TwitchWorker {
  name: string;
  role: string;
  /** the last line this worker wrote in agent.log, without its date */
  last: string;
  lastAt: string | null;
}

export interface TwitchStatus {
  channel: string;
  /** agent.log was written in the last two minutes: a run is going on */
  running: boolean;
  workers: TwitchWorker[];
  streamsScanned: number;
  killsFree: number;
  killsUsed: number;
  edits: { made: number; fresh: number; posted: number; skipped: number };
  chats: number;
  log: string[];
}

interface State {
  chats?: Record<string, unknown>;
  scanned?: Record<string, { skipped?: string }>;
  kills?: Record<string, { edit: string | null }>;
  clips?: Record<string, { kind?: string; status?: string }>;
}

const WORKERS: { name: string; role: string }[] = [
  { name: 'Охотник', role: 'находит новые записи стримов и своих убийств в них' },
  { name: 'Монтажёр', role: 'собирает эдиты из неиспользованных убийств, в бит' },
  { name: 'Доставка', role: 'шлёт готовое в Telegram-бота с кнопками' },
];

/** What the Twitch workers did, from their own state.json and agent.log; null when the folder is not there. */
export function twitchStatus(dir = TWITCH_DIR, now = Date.now()): TwitchStatus | null {
  const statePath = join(dir, 'state.json');
  if (!existsSync(statePath)) return null;
  let state: State = {};
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8')) as State;
  } catch {
    // being written right now: show what the log says
  }
  const logPath = join(dir, 'agent.log');
  const lines = existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n').filter((l) => /^\d{2}\.\d{2} \d{2}:\d{2}:\d{2} /.test(l)) : [];
  const running = existsSync(logPath) && now - statSync(logPath).mtimeMs < 120_000;
  const kills = Object.values(state.kills ?? {});
  const edits = Object.values(state.clips ?? {}).filter((c) => c.kind === 'edit');
  const n = (st: string) => edits.filter((e) => e.status === st).length;
  return {
    channel: 'nosleepfucker',
    running,
    workers: WORKERS.map((w) => {
      const line = [...lines].reverse().find((l) => l.slice(15).startsWith(`${w.name}:`));
      return { ...w, last: line ? line.slice(15 + w.name.length + 1).trim() : 'ещё не работал', lastAt: line ? line.slice(0, 14) : null };
    }),
    streamsScanned: Object.values(state.scanned ?? {}).filter((s) => !s.skipped).length,
    killsFree: kills.filter((k) => !k.edit).length,
    killsUsed: kills.filter((k) => k.edit).length,
    edits: { made: edits.length, fresh: n('new'), posted: n('posted'), skipped: n('skipped') },
    chats: Object.keys(state.chats ?? {}).length,
    log: lines.slice(-6).map((l) => l.split('\n')[0]!),
  };
}
