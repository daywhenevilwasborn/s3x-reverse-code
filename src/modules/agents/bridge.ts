import { spawn } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { BridgeInfo, BridgeSession, BridgeTurn, BridgeUsage, SessionId } from './contract';

/** Where the status line of each Claude Code account writes its limits and context (see usage_statusline.py). */
export const USAGE_DIR = 'D:/claude-eye/usage';

interface BridgeState {
  port: number;
  token: string;
  pid: number;
  version: number;
}

/**
 * The session bridge as seen from REVERSE: it lives in its own folder under app data and runs as a separate,
 * detached Node process (bridge/host.mjs), so the app can restart without cutting a conversation. This side only
 * finds it, starts it when it is not running, and asks it to start or stop a session. The terminal stream itself
 * goes straight from the renderer to the bridge over a loopback WebSocket with the token.
 */
/** Run by `node -e` with the host path as argv[1]: starts the host detached (no console, out of any job) and exits. */
const BRIDGE_HOP = "require('child_process').spawn(process.execPath,[process.argv[1]],{detached:true,stdio:'ignore',windowsHide:true}).unref()";

export class BridgeClient {
  constructor(
    private readonly dir: string,
    private readonly usageDir = USAGE_DIR,
    private readonly node = 'node',
  ) {}

  get installed(): boolean {
    return existsSync(join(this.dir, 'host.mjs')) && existsSync(join(this.dir, 'node_modules', '@lydell', 'node-pty'));
  }

  private async state(): Promise<BridgeState | null> {
    try {
      const s = JSON.parse(await fs.readFile(join(this.dir, 'bridge.json'), 'utf8')) as Partial<BridgeState>;
      return typeof s.port === 'number' && typeof s.token === 'string' ? (s as BridgeState) : null;
    } catch {
      return null;
    }
  }

  private async call<T>(st: BridgeState, path: string, body?: unknown): Promise<T> {
    const r = await fetch(`http://127.0.0.1:${st.port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-bridge-token': st.token, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(2500),
    });
    if (!r.ok) throw new Error(`bridge ${path}: ${r.status}`);
    return (await r.json()) as T;
  }

  private async ping(): Promise<{ st: BridgeState; sessions: BridgeSession[]; version: number } | null> {
    const st = await this.state();
    if (!st) return null;
    try {
      const r = await this.call<{ sessions: BridgeSession[]; version: number }>(st, '/ping');
      return { st, sessions: r.sessions, version: r.version };
    } catch {
      return null;
    }
  }

  private starting: Promise<{ st: BridgeState; sessions: BridgeSession[]; version: number } | null> | null = null;

  /** Starts the bridge when it does not answer; waits up to ~6 s for it to come up. Calls made meanwhile share
   *  the same start, so two windows asking at once never launch two bridges. */
  ensure(): Promise<{ st: BridgeState; sessions: BridgeSession[]; version: number } | null> {
    if (!this.starting) this.starting = this.launch().finally(() => (this.starting = null));
    return this.starting;
  }

  private async launch(): Promise<{ st: BridgeState; sessions: BridgeSession[]; version: number } | null> {
    const live = await this.ping();
    if (live || !this.installed) return live;
    // On Windows the bridge must not be REVERSE's child: closing the app with its process tree (taskkill /T, as an
    // install does) would take the conversations with it. A short-lived node hop starts the bridge and exits at once,
    // so the bridge is left without a parent in REVERSE's tree. Both are detached, i.e. started with no console at
    // all: `cmd /c start /b` used to give the bridge a fresh console, which Windows 11 opens as an empty Terminal window.
    const host = join(this.dir, 'host.mjs');
    const child =
      process.platform === 'win32'
        ? spawn(this.node, ['-e', BRIDGE_HOP, host], { cwd: this.dir, detached: true, stdio: 'ignore', windowsHide: true })
        : spawn(this.node, [host], { cwd: this.dir, detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
    for (let i = 0; i < 24; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const p = await this.ping();
      if (p) return p;
    }
    return null;
  }

  async info(): Promise<BridgeInfo> {
    const live = await this.ensure();
    return {
      installed: this.installed,
      running: !!live,
      version: live?.version ?? null,
      port: live?.st.port ?? null,
      token: live?.st.token ?? null,
      sessions: live?.sessions ?? [],
      usage: await readUsage(this.usageDir),
    };
  }

  async start(id: SessionId, mode: 'continue' | 'new'): Promise<BridgeInfo> {
    const live = await this.ensure();
    if (!live) throw new Error(this.installed ? 'мост не запустился' : 'мост не установлен');
    await this.call(live.st, '/start', { id, mode });
    return this.info();
  }

  async stop(id: SessionId): Promise<BridgeInfo> {
    const live = await this.ping();
    if (live) await this.call(live.st, '/stop', { id });
    await new Promise((r) => setTimeout(r, 400));
    return this.info();
  }
}

/** Limits and context of both accounts, from the status-line snapshots. A half-written file is skipped. */
export async function readUsage(dir: string, now = Date.now()): Promise<BridgeUsage[]> {
  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out: BridgeUsage[] = [];
  for (const n of names.sort()) {
    try {
      const j = JSON.parse(await fs.readFile(join(dir, n), 'utf8')) as {
        account?: string;
        at?: string;
        five_hour?: { used_percentage?: number; resets_at?: number } | null;
        seven_day?: { used_percentage?: number; resets_at?: number } | null;
        context?: { used_percentage?: number | null } | null;
        model?: string | null;
      };
      const win = (w?: { used_percentage?: number; resets_at?: number } | null) => {
        if (!w || typeof w.used_percentage !== 'number' || typeof w.resets_at !== 'number') return null;
        const resetsAt = w.resets_at * 1000;
        // a window that has already reset is empty, whatever the old snapshot says
        return { pct: resetsAt > now ? Math.round(w.used_percentage) : 0, resetsAt: new Date(resetsAt).toISOString() };
      };
      const ctx = j.context?.used_percentage;
      out.push({
        account: j.account ?? n.replace(/\.json$/, ''),
        at: j.at ?? null,
        fiveHour: win(j.five_hour),
        week: win(j.seven_day),
        context: typeof ctx === 'number' ? Math.round(ctx) : null,
        model: j.model ?? null,
      });
    } catch {
      /* skipped until the next write */
    }
  }
  return out;
}

/** Where each account keeps its conversations (Claude Code writes one .jsonl per session under projects/<folder>/). */
export const TRANSCRIPT_ROOTS: Record<SessionId, string> = { llivel: 'C:/Users/me/.claude/projects', eye: 'D:/claude-eye/projects' };

interface Entry {
  type?: string;
  isSidechain?: boolean;
  timestamp?: string;
  message?: { id?: string; role?: string; stop_reason?: string | null; content?: string | { type?: string; text?: string }[] };
}

/**
 * Reads one turn out of transcripts: finds the prompt the voice typed in (the newest user line with that text, not
 * older than `since`), then counts the tool steps after it and, once the model ends its turn, returns its last words.
 * Pure over the lines, so it is tested without files.
 */
export function turnFromLines(lines: string[], prompt: string, since: number): BridgeTurn {
  const want = prompt.replace(/\s+/g, ' ').trim();
  const entries: Entry[] = [];
  for (const l of lines) {
    try {
      entries.push(JSON.parse(l) as Entry);
    } catch {
      /* a line still being written */
    }
  }
  let start = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    const c = e.message?.content;
    if (e.type !== 'user' || e.isSidechain || typeof c !== 'string') continue;
    if (Date.parse(e.timestamp ?? '') < since - 5_000) break;
    if (c.replace(/\s+/g, ' ').trim() === want) {
      start = i;
      break;
    }
  }
  if (start < 0) return { state: 'missing', steps: 0, text: '' };
  let steps = 0;
  let endId: string | null = null;
  const said: string[] = [];
  for (let i = start + 1; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.type === 'user' && !e.isSidechain && typeof e.message?.content === 'string') break; // the next prompt
    if (e.type !== 'assistant' || e.isSidechain) continue;
    const c = Array.isArray(e.message?.content) ? e.message!.content : [];
    steps += c.filter((b) => b.type === 'tool_use').length;
    for (const b of c) if (b.type === 'text' && b.text?.trim()) said.push(b.text.trim());
    if (e.message?.stop_reason === 'end_turn' && c.some((b) => b.type === 'text')) endId = e.message.id ?? null;
  }
  if (!endId) return { state: 'working', steps, text: '', said };
  const text = entries
    .slice(start + 1)
    .filter((e) => e.type === 'assistant' && !e.isSidechain && e.message?.id === endId)
    .flatMap((e) => (Array.isArray(e.message?.content) ? e.message!.content : []))
    .filter((b) => b.type === 'text' && b.text)
    .map((b) => b.text!.trim())
    .join('\n\n');
  return { state: 'done', steps, text, said };
}

/** The turn in whichever transcript of that account was written to since the prompt went in. */
export async function readTurn(id: SessionId, prompt: string, sinceIso: string, roots = TRANSCRIPT_ROOTS): Promise<BridgeTurn> {
  const since = Date.parse(sinceIso) || Date.now();
  const root = roots[id];
  const files: { path: string; mtime: number }[] = [];
  try {
    for (const dir of await fs.readdir(root)) {
      let names: string[];
      try {
        names = await fs.readdir(join(root, dir));
      } catch {
        continue;
      }
      for (const n of names) {
        if (!n.endsWith('.jsonl')) continue;
        const path = join(root, dir, n);
        const st = await fs.stat(path).catch(() => null);
        if (st && st.mtimeMs >= since - 5_000) files.push({ path, mtime: st.mtimeMs });
      }
    }
  } catch {
    return { state: 'missing', steps: 0, text: '' };
  }
  for (const f of files.sort((a, b) => b.mtime - a.mtime)) {
    const fh = await fs.open(f.path, 'r');
    try {
      const { size } = await fh.stat();
      const len = Math.min(size, 4 * 1024 * 1024);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, size - len);
      const lines = buf.toString('utf8').split('\n');
      if (len < size) lines.shift(); // the first line is cut
      const t = turnFromLines(lines, prompt, since);
      if (t.state !== 'missing') return t;
    } finally {
      await fh.close();
    }
  }
  return { state: 'missing', steps: 0, text: '' };
}
