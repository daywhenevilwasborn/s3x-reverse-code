import { performance } from 'node:perf_hooks';
import { profiler } from './core/profile';
import type { AppContext } from './core/context';
import type { Reminder } from './module-types';

/** Collects reminders from all modules (a failing module never blocks the others). */
export function collectReminders(ctx: AppContext, now: Date): Reminder[] {
  const out: Reminder[] = [];
  for (const module of ctx.modules) {
    if (!module.reminders) continue;
    try {
      out.push(...module.reminders(ctx, now));
    } catch (error) {
      ctx.log.warn(`reminders of ${module.id} failed`, error);
    }
  }
  return out;
}

/**
 * One scheduler pass: fires each new reminder once (keys are recorded in `notification_log`),
 * honouring the per-category switches in Settings → Notifications. Returns the number of toasts.
 */
export function runReminderTick(ctx: AppContext, now: Date = ctx.clock.now()): number {
  const prefs = ctx.settings.section('notifications');
  if (!prefs.enabled) return 0;
  let fired = 0;
  for (const reminder of collectReminders(ctx, now)) {
    if (!prefs[reminder.category]) continue;
    if (!ctx.notifications.claim(reminder.key)) continue;
    ctx.notifier.show({ title: reminder.title, body: reminder.body, target: reminder.target, kind: reminder.category });
    fired += 1;
  }
  return fired;
}

/** One full pass: reminders, then every module's `tick` hook (time-based events), then pruning. */
export function runSchedulerTick(ctx: AppContext, now: Date = ctx.clock.now()): void {
  runReminderTick(ctx, now);
  for (const module of ctx.modules) {
    if (!module.tick) continue;
    try {
      module.tick(ctx, now);
    } catch (error) {
      ctx.log.warn(`tick of ${module.id} failed`, error);
    }
  }
  ctx.notifications.prune();
}

/** Runs `runSchedulerTick` every minute in the main process (survives the window being closed). */
export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private startTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly ctx: AppContext,
    private readonly intervalMs = 60_000,
  ) {}

  start(): void {
    this.stop();
    this.startTimer = setTimeout(() => this.tick(), 5_000);
    this.timer = setInterval(() => this.tick(), this.intervalMs);
  }

  tick(): void {
    try {
      const t = performance.now();
      runSchedulerTick(this.ctx);
      profiler.add('jobs', 'планировщик (минутный шаг)', performance.now() - t);
    } catch (error) {
      this.ctx.log.error('scheduler tick failed', error);
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.startTimer) clearTimeout(this.startTimer);
    this.timer = null;
    this.startTimer = null;
  }
}
