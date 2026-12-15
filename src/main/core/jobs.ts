import { performance } from 'node:perf_hooks';
import { profiler } from './profile';

/**
 * The background jobs of the modules in one place. Before, each module kept its own setInterval: a slow pass
 * could start again over itself (Useme, the site feed, the finder had no guard), the speedometer saw none of them, and
 * nobody could say what REVERSE was busy with right now. A job here never overlaps itself, its time goes to the
 * profiler under its label, and `list()` answers «what runs, how often, how long the last pass took».
 */
export interface JobSpec {
  /** stable id, e.g. `leads.screening` */
  id: string;
  /** words for a person (the speedometer and reverse_health show them) */
  label: string;
  /** first pass after start, ms */
  firstMs: number;
  /** then every, ms */
  everyMs: number;
  /** one pass; a returned promise is waited for before the next pass may start */
  run: () => unknown;
  /** where a failed pass is written (a job reports its own health; this is only the log line) */
  onError?: (error: unknown) => void;
}

export interface JobInfo {
  id: string;
  label: string;
  everyMin: number;
  running: boolean;
  runs: number;
  /** passes skipped because the previous one was still going */
  skipped: number;
  lastStartedAt: string | null;
  lastMs: number | null;
}

interface State extends JobInfo {
  timers: ReturnType<typeof setTimeout>[];
}

export class BackgroundJobs {
  private readonly jobs = new Map<string, State>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  /** Schedules a job; returns its cancel. A second `every` with the same id replaces the first. */
  every(spec: JobSpec): () => void {
    this.cancel(spec.id);
    const state: State = { id: spec.id, label: spec.label, everyMin: Math.round((spec.everyMs / 60_000) * 10) / 10, running: false, runs: 0, skipped: 0, lastStartedAt: null, lastMs: null, timers: [] };
    this.jobs.set(spec.id, state);
    const pass = () => void this.pass(state, spec);
    state.timers.push(setTimeout(pass, spec.firstMs), setInterval(pass, spec.everyMs));
    return () => this.cancel(spec.id);
  }

  /** One pass now, as the timer would run it (also used by tests). */
  async pass(state: State, spec: JobSpec): Promise<void> {
    if (state.running) {
      state.skipped += 1;
      return;
    }
    state.running = true;
    state.lastStartedAt = this.now().toISOString();
    const t = performance.now();
    try {
      await spec.run();
    } catch (error) {
      spec.onError?.(error);
    } finally {
      const ms = performance.now() - t;
      state.running = false;
      state.runs += 1;
      state.lastMs = Math.round(ms);
      profiler.add('jobs', spec.label, ms);
    }
  }

  /** Runs a scheduled job's pass now (tests, «resume» after sleep). */
  runNow(id: string, spec: JobSpec): Promise<void> {
    const state = this.jobs.get(id);
    return state ? this.pass(state, spec) : Promise.resolve();
  }

  cancel(id: string): void {
    const state = this.jobs.get(id);
    if (!state) return;
    for (const t of state.timers) clearTimeout(t);
    this.jobs.delete(id);
  }

  cancelAll(): void {
    for (const id of Array.from(this.jobs.keys())) this.cancel(id); // a copy: cancel() removes the job
  }

  list(): JobInfo[] {
    return [...this.jobs.values()].map(({ timers: _timers, ...info }) => ({ ...info }));
  }
}

/** One set of background jobs for the whole main process (modules start once per app). */
export const backgroundJobs = new BackgroundJobs();
