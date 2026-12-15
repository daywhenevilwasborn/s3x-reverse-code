/**
 * The guard of the debugging port (Settings → «Лливель: доступ к программе»).
 *
 * The port has no password: any program on this computer that reaches it can drive the app. The guard cannot lock
 * it, it watches: every few seconds it reads the computer's TCP table, finds who is connected to the port and which
 * program that is. Claude Code sessions (Llivel, the Eye) and programs the owner trusted are logged quietly; anything
 * else raises an alarm (toast + sound + journal). It also checks that the port listens on this computer only, that
 * the app was not started with a port or a Node inspector the settings did not ask for, and closes the link after
 * hours without use. No Electron import: the runtime pieces (netstat, process lookup, toast, restart) are injected.
 */
import type { LinkEvent, LinkEventKind, LinkStatus } from '@shared/link-guard';

export type { LinkStatus };

export interface Endpoint {
  addr: string;
  port: number;
}

export interface TcpRow {
  local: Endpoint;
  remote: Endpoint;
  state: string;
  pid: number;
}

/** One line of `netstat -ano -p tcp` (IPv4 and IPv6 forms). */
function endpoint(text: string): Endpoint | null {
  const i = text.lastIndexOf(':');
  if (i < 0) return null;
  const port = Number(text.slice(i + 1));
  if (!Number.isInteger(port)) return null;
  return { addr: text.slice(0, i).replace(/^\[|\]$/g, ''), port };
}

export function parseNetstat(text: string): TcpRow[] {
  const rows: TcpRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length !== 5 || !/^TCP/i.test(parts[0]!)) continue;
    const local = endpoint(parts[1]!);
    const remote = endpoint(parts[2]!);
    const pid = Number(parts[4]);
    if (!local || !remote || !Number.isInteger(pid)) continue;
    rows.push({ local, remote, state: parts[3]!.toUpperCase(), pid });
  }
  return rows;
}

export function isLoopback(addr: string): boolean {
  return addr.startsWith('127.') || addr === '::1' || addr === '0:0:0:0:0:0:0:1';
}

export interface PortView {
  /** addresses the port listens on */
  listening: Endpoint[];
  /** listening somewhere other than this computer (0.0.0.0, a network address) */
  exposed: boolean;
  /** live client sockets: client pid + its own port */
  clients: { pid: number; port: number }[];
  /** client ports of connections that already closed (TIME_WAIT): seen, owner unknown */
  closed: number[];
}

/** What the TCP table says about one port of the app (ownPids = the app's processes, the server side). */
export function inspectPort(rows: TcpRow[], port: number, ownPids: ReadonlySet<number>): PortView {
  const listening = rows.filter((r) => r.state === 'LISTENING' && r.local.port === port && ownPids.has(r.pid)).map((r) => r.local);
  const clients = new Map<number, number>();
  const closed = new Set<number>();
  for (const r of rows) {
    if (r.remote.port === port && isLoopback(r.remote.addr) && r.state === 'ESTABLISHED' && !ownPids.has(r.pid)) clients.set(r.local.port, r.pid);
  }
  for (const r of rows) {
    if (r.state !== 'TIME_WAIT') continue;
    // either side may be the one that closed first
    if (r.local.port === port && isLoopback(r.local.addr)) closed.add(r.remote.port);
    else if (r.remote.port === port && isLoopback(r.remote.addr)) closed.add(r.local.port);
  }
  return {
    listening,
    exposed: listening.some((e) => !isLoopback(e.addr)),
    clients: [...clients].map(([p, pid]) => ({ pid, port: p })),
    closed: [...closed].filter((p) => !clients.has(p)),
  };
}

export interface ProcInfo {
  pid: number;
  name: string;
  path: string;
  /** names of the parents, nearest first */
  parents: string[];
}

/** Claude Code (Llivel, the Eye) and whatever it started, or a program the owner trusted by its path. */
export function isTrusted(proc: ProcInfo, trustedPaths: readonly string[]): boolean {
  const trusted = new Set(trustedPaths.map((p) => p.toLowerCase()));
  if (proc.path && trusted.has(proc.path.toLowerCase())) return true;
  return [proc.name, ...proc.parents].some((n) => /^claude(\.exe)?$/i.test(n));
}

/** Command-line ways into the app that the settings never ask for. */
export function launchProblems(input: { argv: readonly string[]; flagOn: boolean; portSwitch: string; inspectorUrl: string | undefined; runAsNode: boolean }): string[] {
  const out: string[] = [];
  if (input.portSwitch && !input.flagOn) out.push(`запуск с открытым портом ${input.portSwitch}, хотя связь выключена`);
  if (input.argv.some((a) => a.startsWith('--remote-debugging-address=') && !/=(127\.0\.0\.1|localhost|::1)$/.test(a))) out.push('порт попросили открыть в сеть (--remote-debugging-address)');
  if (input.argv.some((a) => a.startsWith('--remote-debugging-pipe'))) out.push('запуск с каналом отладки (--remote-debugging-pipe)');
  if (input.inspectorUrl) out.push('открыт отладчик Node (--inspect): полный доступ к программе');
  if (input.runAsNode) out.push('переменная ELECTRON_RUN_AS_NODE');
  return out;
}

export interface LinkGuardDeps {
  port: number | null;
  ownPids: () => ReadonlySet<number>;
  netstat: () => Promise<string>;
  lookup: (pid: number) => Promise<ProcInfo | null>;
  /** a Claude Code process is running on this computer */
  claudeRunning: () => Promise<boolean>;
  trustedPaths: () => readonly string[];
  autoOffHours: () => number;
  /** the window is in front: the owner is working, do not restart under him */
  busy: () => boolean;
  alarm: (title: string, body: string) => void;
  journal: (event: LinkEvent) => void;
  closeLink: () => void;
  now: () => Date;
}

const MAX_EVENTS = 40;

export class LinkGuard {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private known = new Map<number, ProcInfo & { trusted: boolean }>();
  private seenPorts = new Set<number>();
  private live: LinkStatus['clients'] = [];
  private events: LinkEvent[] = [];
  private exposed = false;
  private lastUse: number;
  /** a trusted client was here recently: short connections around it are its own */
  private trustedAt = 0;
  private closing = false;
  private reported = new Set<number>();

  constructor(private readonly d: LinkGuardDeps) {
    this.lastUse = d.now().getTime();
  }

  start(everyMs = 1500): void {
    if (this.d.port == null || this.timer) return;
    this.timer = setInterval(() => void this.tick(), everyMs);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  record(kind: LinkEventKind, text: string, path?: string): void {
    const event: LinkEvent = { at: this.d.now().toISOString(), kind, text, ...(path ? { path } : {}) };
    this.events.unshift(event);
    this.events.length = Math.min(this.events.length, MAX_EVENTS);
    this.d.journal(event);
  }

  status(): LinkStatus {
    const hours = this.d.autoOffHours();
    return {
      open: this.d.port != null,
      port: this.d.port,
      exposed: this.exposed,
      clients: this.live,
      events: this.events,
      autoOffHours: hours,
      autoOffAt: this.d.port != null && hours > 0 ? new Date(this.lastUse + hours * 3_600_000).toISOString() : null,
    };
  }

  async tick(): Promise<void> {
    const port = this.d.port;
    if (port == null || this.running) return;
    this.running = true;
    try {
      const view = inspectPort(parseNetstat(await this.d.netstat()), port, this.d.ownPids());
      const now = this.d.now().getTime();

      if (view.exposed && !this.exposed) {
        this.exposed = true;
        const where = view.listening.map((e) => `${e.addr}:${e.port}`).join(', ');
        this.record('exposed', `порт открыт в сеть: ${where}`);
        this.d.alarm('Порт REVERSE открыт в сеть', `${where} · связь выключается`);
        this.close();
        return;
      }

      const live: LinkStatus['clients'] = [];
      // a client seen connected but gone before it could be read (the lookup takes a second or two): its owner is as
      // unknown as a short connection's, and it is treated like one below
      const vanished: number[] = [];
      for (const c of view.clients) {
        let info = this.known.get(c.pid);
        if (!info) {
          const proc = await this.d.lookup(c.pid);
          if (!proc) {
            if (!this.seenPorts.has(c.port)) {
              this.seenPorts.add(c.port);
              vanished.push(c.port);
            }
            continue;
          }
          info = { ...proc, trusted: isTrusted(proc, this.d.trustedPaths()) };
          this.known.set(c.pid, info);
        }
        if (!this.seenPorts.has(c.port)) {
          this.seenPorts.add(c.port);
          const who = info.path || info.name;
          if (info.trusted) {
            // one line per program and minute is enough for a quiet journal
            const last = this.events.find((e) => e.kind === 'trusted' && e.path === who);
            if (!last || now - Date.parse(last.at) > 60_000) this.record('trusted', `${info.name} (${chain(info)})`, who);
          } else if (!this.reported.has(c.pid)) {
            // one alarm per program, not per socket (a client often opens two: the list and the session)
            this.reported.add(c.pid);
            this.record('client', `чужое подключение: ${info.name}${info.parents.length ? ` ← ${info.parents.slice(0, 3).join(' ← ')}` : ''}`, who);
            this.d.alarm('Чужое подключение к REVERSE', `${info.name} · ${who} · порт ${port}`);
          }
        }
        if (info.trusted) this.trustedAt = now;
        this.lastUse = now;
        if (!live.some((l) => l.pid === c.pid)) live.push({ pid: c.pid, name: info.name, path: info.path, trusted: info.trusted });
      }
      this.live = live;

      // a connection that came and went between two looks: the owner cannot be read any more
      const unseen = view.closed.filter((p) => !this.seenPorts.has(p)).concat(vanished);
      for (const p of unseen) this.seenPorts.add(p);
      if (unseen.length) {
        // Claude Code's quick scripts look exactly like this; while it works here a short one only goes to the journal
        const quiet = now - this.trustedAt <= 120_000 || (await this.d.claudeRunning());
        this.record('short', `короткое подключение (${unseen.length}), программа ушла раньше, чем её увидели${quiet ? ' · Claude Code работает рядом' : ''}`);
        if (!quiet) this.d.alarm('Короткое подключение к REVERSE', `${unseen.length} · программа не определена · порт ${port}`);
      }
      if (unseen.length) this.lastUse = now;
      if (this.seenPorts.size > 5000) this.seenPorts = new Set(view.closed.concat(view.clients.map((c) => c.port)));

      const hours = this.d.autoOffHours();
      if (hours > 0 && now - this.lastUse > hours * 3_600_000 && !this.d.busy()) {
        this.record('autooff', `${hours} ч без подключений: связь выключена`);
        this.close();
      }
    } catch {
      // netstat missing or busy: the next look will try again
    } finally {
      this.running = false;
    }
  }

  close(): void {
    if (this.closing) return;
    this.closing = true;
    this.stop();
    this.d.closeLink();
  }
}

function chain(p: ProcInfo): string {
  return [p.name, ...p.parents].slice(0, 4).join(' ← ');
}
