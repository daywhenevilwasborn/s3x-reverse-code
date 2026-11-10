import { spawn } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { BridgeInfo, BridgeSession, BridgeUsage, SessionId } from './contract';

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

  /** Starts the bridge when it does not answer; waits up to ~6 s for it to come up. */
  async ensure(): Promise<{ st: BridgeState; sessions: BridgeSession[]; version: number } | null> {
    const live = await this.ping();
    if (live || !this.installed) return live;
    // On Windows the bridge must not be REVERSE's child: closing the app with its process tree (taskkill /T, as an
    // install does) would take the conversations with it. `cmd /c start /b` hands it over and exits at once, so the
    // bridge is left without a parent in REVERSE's tree.
    const host = join(this.dir, 'host.mjs');
    const child =
      process.platform === 'win32'
        ? spawn(process.env['ComSpec'] ?? 'cmd.exe', ['/d', '/s', '/c', `"start "" /b "${this.node}" "${host}""`], { cwd: this.dir, detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true })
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
