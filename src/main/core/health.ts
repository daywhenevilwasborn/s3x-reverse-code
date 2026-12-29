import type { Db } from '../db/connection';
import type { ActivityLog } from './activity';
import { nowIso, type Clock } from './clock';
import type { Notifier } from './context';
import type { EventBus } from './events';

/**
 * The pulse of background jobs (the PageSpeed key could stop working and REVERSE would just stop measuring,
 * with nobody knowing). Every background job reports «worked» or «broke»; a break becomes a toast with what broke
 * and how to fix it, once, then a reminder every 12 hours while it stays broken, and «снова работает» when it heals.
 * Short blips do not shout: a job may ask for several fails in a row before it counts as broken.
 *
 * A refusal from the other side (27.12: the state's file server lost its public folder, and for five days the system
 * looked for a repair on our side) is kept apart: `outside`, said by the job only when the cause is confirmed, not
 * guessed. It is watched and named in every report, but it is not «сломано» and nobody repairs it. After OUTSIDE_DAYS
 * it counts as broken again: a source that stays shut so long is the owner's decision.
 *
 * No internet on this computer (29.12: every outage shouted «Не работает» once per job, then «Снова работает» once per job)
 * is one fact: two jobs failing with a network error become the one row NET_JOB with one toast. The jobs themselves are
 * not marked, nobody repairs them, and the first of them that works again ends the outage.
 */
export interface JobFailure {
  /** what went wrong, in words a person understands (shown in the toast) */
  error: string;
  /** what to do about it */
  hint?: string;
  /** fails in a row before it counts as broken (network blips); default 1 */
  after?: number;
  /** the other side refuses and said so itself: nothing to repair here */
  outside?: boolean;
}

export interface JobHealthRow {
  job: string;
  label: string;
  ok: boolean;
  fails: number;
  lastError: string;
  hint: string;
  lastOkAt: string | null;
  failingSince: string | null;
  checkedAt: string;
  /** shut on the other side (see JobHealth) */
  outside: boolean;
}

interface Row {
  job: string;
  label: string;
  ok: number;
  fails: number;
  last_error: string;
  hint: string;
  last_ok_at: string | null;
  failing_since: string | null;
  notified_at: string | null;
  checked_at: string;
  outside: number;
}

const REMIND_MS = 12 * 3_600_000;
/** the job name of this computer's own connection */
export const NET_JOB = 'net';
const NET_LABEL = 'интернет на этом компьютере';
/** errors that say «no network here», not «the site is broken» */
const NO_NET = /ERR_(NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|ADDRESS_UNREACHABLE)|\b(ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN)\b/;
/** two jobs that failed so within this time mean the connection, not two broken sites at once */
const NET_WINDOW_MS = 15 * 60_000;
export const OUTSIDE_DAYS = 14;
/** the condition of a job broken on our side, for SQL over job_health */
export const BROKEN_SQL = 'ok = 0 AND outside = 0';

export class JobHealth {
  /** jobs whose last run met «no network», and when */
  private readonly noNet = new Map<string, number>();
  private fresh = true;

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly events: EventBus,
    private readonly activity: ActivityLog,
    private readonly notifier: Notifier,
  ) {}

  private row(job: string): Row | undefined {
    return this.db.prepare('SELECT * FROM job_health WHERE job = ?').get(job) as Row | undefined;
  }

  /** An outage left over from the last run of the program: which jobs waited for it is forgotten, so it goes quietly. */
  private wake(): void {
    if (!this.fresh) return;
    this.fresh = false;
    this.retire(NET_JOB, 'программа запущена заново');
  }

  /** A failure for want of a network: true when it is the connection's outage and not this job's own trouble. */
  private outage(job: string, label: string, error: string): boolean {
    if (!NO_NET.test(error)) {
      this.noNet.delete(job);
      return false;
    }
    const at = this.clock.now().getTime();
    for (const [j, seen] of this.noNet) if (at - seen > NET_WINDOW_MS) this.noNet.delete(j);
    this.noNet.set(job, at);
    const known = this.row(NET_JOB)?.ok === 0;
    if (!known && this.noNet.size < 2) return false;
    const now = nowIso(this.clock);
    this.db
      .prepare(
        `INSERT INTO job_health (job, label, ok, fails, last_error, hint, last_ok_at, failing_since, notified_at, outside, checked_at)
         VALUES (?, ?, 0, 1, 'нет связи', 'работы, которым нужна сеть, продолжат сами', NULL, ?, ?, 1, ?)
         ON CONFLICT(job) DO UPDATE SET ok = 0, fails = fails + 1, last_error = excluded.last_error, hint = excluded.hint, outside = 1,
           failing_since = COALESCE(job_health.failing_since, excluded.failing_since), checked_at = excluded.checked_at`,
      )
      .run(NET_JOB, NET_LABEL, now, now, now);
    if (!known) {
      this.activity.add('core', 'job.failed', { job: NET_JOB, label: NET_LABEL, error: `нет связи: ${label}` });
      this.notifier.show({ title: 'Нет интернета', body: 'Работы, которым нужна сеть, ждут и продолжат сами. Делать ничего не нужно.', kind: 'system', tone: 'new' });
      this.events.emit({ type: 'data:changed', namespace: 'health' });
    }
    return true;
  }

  /** The job did its work. Heals a broken job (with a «снова работает» toast). */
  ok(job: string, label: string): void {
    this.wake();
    if (this.noNet.has(job)) {
      this.noNet.clear();
      if (this.row(NET_JOB)?.ok === 0) this.ok(NET_JOB, NET_LABEL);
    }
    const now = nowIso(this.clock);
    const prev = this.row(job);
    this.db
      .prepare(
        `INSERT INTO job_health (job, label, ok, fails, last_error, hint, last_ok_at, failing_since, notified_at, checked_at)
         VALUES (?, ?, 1, 0, '', '', ?, NULL, NULL, ?)
         ON CONFLICT(job) DO UPDATE SET label = excluded.label, ok = 1, fails = 0, last_error = '', hint = '',
           last_ok_at = excluded.last_ok_at, failing_since = NULL, notified_at = NULL, outside = 0, checked_at = excluded.checked_at`,
      )
      .run(job, label, now, now);
    if (prev && prev.ok === 0) {
      this.activity.add('core', 'job.recovered', { job, label });
      this.notifier.show({ title: `Снова работает: ${label}`, body: `Было: ${prev.last_error}`.slice(0, 200), kind: 'system', tone: 'ok' });
      this.events.emit({ type: 'data:changed', namespace: 'health' });
    }
  }

  /**
   * The job is not expected to work any more (an engine switched off by hand): its broken mark goes away quietly. `ok()`
   * would say «Снова работает», which would not be true (Mistral's «402» hung in the pulse after it was off).
   */
  retire(job: string, why: string): void {
    const prev = this.row(job);
    if (!prev) return;
    this.db.prepare('DELETE FROM job_health WHERE job = ?').run(job);
    if (prev.ok === 0) {
      this.activity.add('core', 'job.retired', { job, label: prev.label, why });
      this.events.emit({ type: 'data:changed', namespace: 'health' });
    }
  }

  /** The job could not do its work. Returns true when this call made it count as broken (a toast went out). */
  fail(job: string, label: string, failure: JobFailure): boolean {
    this.wake();
    if (this.outage(job, label, failure.error)) return false;
    const now = nowIso(this.clock);
    const prev = this.row(job);
    const fails = (prev?.fails ?? 0) + 1;
    // a first network error may be the start of an outage: the job alone is judged from the third in a row
    const broken = fails >= Math.max(NO_NET.test(failure.error) ? 3 : 1, failure.after ?? 1);
    const wasBroken = prev?.ok === 0;
    const since = prev?.failing_since ?? now;
    const outside = broken && failure.outside === true && this.clock.now().getTime() - Date.parse(since) < OUTSIDE_DAYS * 86_400_000;
    const turnedOurs = wasBroken && prev?.outside === 1 && !outside;
    const remind = wasBroken && !outside && (!prev?.notified_at || this.clock.now().getTime() - Date.parse(prev.notified_at) >= REMIND_MS);
    const changedError = wasBroken && !outside && prev?.last_error !== failure.error;
    const shout = broken && (!wasBroken || remind || changedError || turnedOurs);
    this.db
      .prepare(
        `INSERT INTO job_health (job, label, ok, fails, last_error, hint, last_ok_at, failing_since, notified_at, outside, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
         ON CONFLICT(job) DO UPDATE SET label = excluded.label, ok = excluded.ok, fails = excluded.fails,
           last_error = excluded.last_error, hint = excluded.hint, failing_since = excluded.failing_since,
           notified_at = COALESCE(excluded.notified_at, job_health.notified_at), outside = excluded.outside, checked_at = excluded.checked_at`,
      )
      .run(job, label, broken ? 0 : 1, fails, failure.error.slice(0, 300), (failure.hint ?? '').slice(0, 300), since, shout ? now : null, outside ? 1 : 0, now);
    if (shout) {
      this.activity.add('core', 'job.failed', { job, label, error: failure.error.slice(0, 160) });
      this.notifier.show({
        title: `${outside ? 'Закрыто с той стороны' : 'Не работает'}: ${label}`,
        body: [failure.error, failure.hint].filter(Boolean).join(' · ').slice(0, 240),
        kind: 'system',
        tone: 'new',
      });
    }
    if (broken !== wasBroken || shout || (prev?.outside === 1) !== outside) this.events.emit({ type: 'data:changed', namespace: 'health' });
    return shout && !wasBroken;
  }

  list(): JobHealthRow[] {
    return (this.db.prepare('SELECT * FROM job_health ORDER BY ok, job').all() as Row[]).map((r) => ({
      job: r.job,
      label: r.label,
      ok: r.ok === 1,
      fails: r.fails,
      lastError: r.last_error,
      hint: r.hint,
      lastOkAt: r.last_ok_at,
      failingSince: r.failing_since,
      checkedAt: r.checked_at,
      outside: r.outside === 1,
    }));
  }

  broken(): JobHealthRow[] {
    return this.list().filter((r) => !r.ok && !r.outside);
  }

  /** shut on the other side: watched, not repaired */
  outside(): JobHealthRow[] {
    return this.list().filter((r) => !r.ok && r.outside);
  }
}
