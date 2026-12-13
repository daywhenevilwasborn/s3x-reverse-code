import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

type IntervalHistogram = ReturnType<typeof monitorEventLoopDelay>;
import { writeFileSync } from 'node:fs';
import type { Db } from '../db/connection';

/**
 * The speedometer (13.12, Lelouch: «давай дальше улучшать reverse» — measure first, then decide what goes to Rust).
 * Times what the main process spends its time on: every SQL statement (grouped by its text), every screen request
 * (IPC channel) and every background job, plus how long the event loop was blocked and by what. Kept in memory,
 * written to perf.json in the data folder every few minutes; nothing goes into the database. Off with S3X_PROFILE=off.
 */

export interface Stat {
  calls: number;
  totalMs: number;
  maxMs: number;
}

export interface Block {
  at: string;
  ms: number;
  /** what was running when the loop stood still: the job or request open at the time, and the slowest SQL inside */
  during: string;
}

export interface PerfSnapshot {
  since: string;
  at: string;
  uptimeMin: number;
  loop: { p50: number; p99: number; max: number };
  blocks: Block[];
  sql: (Stat & { key: string })[];
  ipc: (Stat & { key: string })[];
  jobs: (Stat & { key: string })[];
  boot: Record<string, number>;
}

const r1 = (x: number): number => Math.round(x * 10) / 10;

/** One statement's text as a key: whitespace folded, cut, so one query with different values is one row. Pure. */
export function sqlKey(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().slice(0, 180);
}

export class Profiler {
  readonly on = process.env['S3X_PROFILE'] !== 'off';
  private readonly since = new Date().toISOString();
  private readonly sql = new Map<string, Stat>();
  private readonly ipc = new Map<string, Stat>();
  private readonly jobs = new Map<string, Stat>();
  private readonly blocks: Block[] = [];
  private readonly boot: Record<string, number> = {};
  private open: string[] = [];
  /** the last job or request that ended, and when: the loop check runs only after a blocking piece of work is over */
  private closed = { key: '', at: 0 };
  /** the slowest statement since the last loop check, so a block can name it */
  private slowest = { key: '', ms: 0 };
  private hist: IntervalHistogram | null = null;
  private timers: NodeJS.Timeout[] = [];

  /** Adds one measure. */
  add(kind: 'sql' | 'ipc' | 'jobs', key: string, ms: number): void {
    const map = this[kind];
    const s = map.get(key) ?? { calls: 0, totalMs: 0, maxMs: 0 };
    s.calls += 1;
    s.totalMs += ms;
    if (ms > s.maxMs) s.maxMs = ms;
    map.set(key, s);
    if (kind === 'sql' && ms > this.slowest.ms) this.slowest = { key, ms };
  }

  /** A boot step's length, ms from the process start. */
  mark(step: string): void {
    this.boot[step] = Math.round(performance.now());
  }

  /** Times `fn` (sync or async) under `key`; while it runs, a loop block is put on it. */
  async time<T>(kind: 'ipc' | 'jobs', key: string, fn: () => Promise<T> | T): Promise<T> {
    if (!this.on) return fn();
    const t = performance.now();
    this.open.push(key);
    try {
      return await fn();
    } finally {
      this.open.splice(this.open.lastIndexOf(key), 1);
      const end = performance.now();
      this.closed = { key, at: end };
      this.add(kind, key, end - t);
    }
  }

  /** Every statement of `db` is timed. Statements prepared before stay as they were. */
  wrapDb(db: Db): Db {
    if (!this.on) return db;
    const prepare = db.prepare.bind(db) as unknown as (sql: string) => Record<string, unknown>;
    const self = this;
    Object.defineProperty(db, 'prepare', {
      configurable: true,
      writable: true,
      value: (sql: string) => {
        const st = prepare(sql);
        const key = sqlKey(sql);
        for (const m of ['run', 'get', 'all'] as const) {
          const f = st[m] as ((...a: unknown[]) => unknown) | undefined;
          if (typeof f !== 'function') continue;
          const bound = f.bind(st);
          st[m] = (...a: unknown[]) => {
            const t = performance.now();
            try {
              return bound(...a);
            } finally {
              self.add('sql', key, performance.now() - t);
            }
          };
        }
        return st;
      },
    });
    return db;
  }

  /** Watches the event loop: a check every 100 ms; a gap over `blockMs` is a block, put on what was running. */
  start(file: string, opts: { blockMs?: number; dumpMin?: number } = {}): void {
    if (!this.on || this.hist) return;
    const blockMs = opts.blockMs ?? 250;
    this.hist = monitorEventLoopDelay({ resolution: 20 });
    this.hist.enable();
    let last = performance.now();
    this.timers.push(
      setInterval(() => {
        const now = performance.now();
        const gap = now - last - 100;
        last = now;
        if (gap > blockMs) {
          const who = this.open.at(-1) ?? (this.closed.at >= now - gap - 100 ? this.closed.key : 'вне задач');
          const during = [who, this.slowest.ms > 20 ? `SQL ${Math.round(this.slowest.ms)} мс: ${this.slowest.key.slice(0, 90)}` : '']
            .filter(Boolean)
            .join(' · ');
          this.blocks.push({ at: new Date().toISOString(), ms: Math.round(gap), during });
          if (this.blocks.length > 300) this.blocks.splice(0, this.blocks.length - 300);
        }
        this.slowest = { key: '', ms: 0 };
      }, 100),
    );
    this.timers.push(setInterval(() => this.dump(file), (opts.dumpMin ?? 5) * 60_000));
    for (const t of this.timers) t.unref();
  }

  stop(file?: string): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (file) this.dump(file);
    this.hist?.disable();
    this.hist = null;
  }

  snapshot(): PerfSnapshot {
    const rows = (m: Map<string, Stat>, n: number) =>
      [...m]
        .map(([key, s]) => ({ key, calls: s.calls, totalMs: Math.round(s.totalMs), maxMs: r1(s.maxMs) }))
        .sort((a, b) => b.totalMs - a.totalMs)
        .slice(0, n);
    const h = this.hist;
    const ms = (ns: number) => r1(ns / 1e6);
    return {
      since: this.since,
      at: new Date().toISOString(),
      uptimeMin: r1(performance.now() / 60_000),
      loop: h ? { p50: ms(h.percentile(50)), p99: ms(h.percentile(99)), max: ms(h.max) } : { p50: 0, p99: 0, max: 0 },
      blocks: [...this.blocks].sort((a, b) => b.ms - a.ms).slice(0, 40),
      sql: rows(this.sql, 40),
      ipc: rows(this.ipc, 30),
      jobs: rows(this.jobs, 40),
      boot: { ...this.boot },
    };
  }

  dump(file: string): void {
    try {
      writeFileSync(file, JSON.stringify(this.snapshot(), null, 1));
    } catch {
      // the speedometer must never break the app
    }
  }
}

export const profiler = new Profiler();
