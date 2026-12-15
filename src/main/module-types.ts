import type { DayKey } from '@shared/dates';
import type { DashboardCounter, DashboardMeter, DeadlineItem, NavTarget, SearchHit } from '@shared/types';
import type { ActionKind } from './core/actions';
import type { AppContext } from './core/context';
import type { Migration } from './db/migrate';
import type { Implementation } from './ipc/router';
import type { AssistantTool } from './system/tool-types';

export type ReminderCategory = 'followUps' | 'deadlines' | 'tasks' | 'signals';

/** A toast the scheduler should fire once (de-duplicated by `key`). */
export interface Reminder {
  key: string;
  category: ReminderCategory;
  title: string;
  body: string;
  target: NavTarget;
}

/**
 * Main-process half of a module (`src/modules/<id>/main.ts`, default export).
 * Every hook is optional except the id and the migrations list.
 */
export interface MainModule {
  readonly id: string;
  /** Plain SQL migrations from `./migrations/NNN_name.sql`. */
  readonly migrations: readonly Migration[];
  /** Typed IPC handlers. */
  ipc?(ctx: AppContext): Implementation[];
  /** Action kinds executed through the ConfirmedAction queue. */
  actionKinds?(ctx: AppContext): ActionKind[];
  /** Read-only tools for the assistant. */
  tools?(ctx: AppContext): AssistantTool[];
  /** Dashboard counters. */
  counters?(ctx: AppContext, today: DayKey): DashboardCounter[];
  /** Dashboard meters (value vs. max). */
  meters?(ctx: AppContext, today: DayKey): DashboardMeter[];
  /** Upcoming deadlines between `from` and `to` (inclusive). */
  deadlines?(ctx: AppContext, from: DayKey, to: DayKey): DeadlineItem[];
  /** Toasts that should fire now (called every minute by the scheduler). */
  reminders?(ctx: AppContext, now: Date): Reminder[];
  /** Time-based work after the reminders (called every minute by the scheduler, never in IPC). */
  tick?(ctx: AppContext, now: Date): void;
  /** Global search (Ctrl+K). */
  search?(ctx: AppContext, query: string, limit: number): SearchHit[];
  /** "Load demo data". Must call `ctx.demo.track(table, id)` for every inserted row. */
  seedDemo?(ctx: AppContext): void;
  /** Runs once after migrations, before IPC is available (seeding, recovery). */
  init?(ctx: AppContext): void;
  /**
   * Connects the module to the outside world and starts its background work: real mail servers, child processes,
   * the microphone, timers. Only the running app calls it, never the tests, so a test is offline by construction
   * (no `process.env.VITEST` checks in the product code).
   */
  start?(ctx: AppContext): void;
  stop?(): void | Promise<void>;
}

export function defineModule(module: MainModule): MainModule {
  return module;
}
