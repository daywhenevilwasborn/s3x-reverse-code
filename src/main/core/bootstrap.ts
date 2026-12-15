import { tappedNotifier } from './notify-tap';
import { budgetedNotifier } from './attention';
import type { Db } from '../db/connection';
import { runMigrations, type AppliedMigration } from '../db/migrate';
import { readOnlyView, type ReadOnlyDb } from '../db/readonly';
import { Router } from '../ipc/router';
import type { MainModule } from '../module-types';
import { ActionQueue } from './actions';
import { ActivityLog } from './activity';
import { JobHealth } from './health';
import { nowIso, type Clock } from './clock';
import type { AppContext, AppPaths, HttpFetch, Notifier, Platform } from './context';
import { coreModule } from './core-module';
import { DemoRegistry } from './demo';
import { EventBus } from './events';
import type { Logger } from './logger';
import { NotificationLog } from './notification-log';
import { SecretStore, type Cipher } from './secrets';
import { SettingsStore, type DeviceSettings } from './settings-store';
import { SOLO, type Team } from './team';
import { AppState } from './state';

export interface BootOptions {
  db: Db;
  clock: Clock;
  paths: AppPaths;
  cipher: Cipher;
  log: Logger;
  notifier: Notifier;
  http: HttpFetch;
  platform: Platform;
  /** Registry modules (the core module is prepended automatically). */
  modules: readonly MainModule[];
  /** Opens the read-only connection for assistant tools; defaults to a guarded view of `db`. */
  openReadDb?: () => ReadOnlyDb;
  /** solo unless the computer was set up for the shared team */
  team?: Team;
  /** this computer's own settings file (shared mode) */
  deviceSettings?: DeviceSettings;
  /** Called once before pending migrations change a database that already has data (a safety copy goes here). */
  beforeMigrate?: () => void;
}

export interface Booted {
  ctx: AppContext;
  router: Router;
  applied: AppliedMigration[];
}

/** Migrates the database, wires services, registers action kinds and IPC handlers. */
export function boot(options: BootOptions): Booted {
  const modules: MainModule[] = [coreModule, ...options.modules];
  const ids = new Set<string>();
  for (const module of modules) {
    if (ids.has(module.id)) throw new Error(`module "${module.id}" registered twice`);
    ids.add(module.id);
  }

  const { db, clock, log } = options;
  const applied = runMigrations(
    db,
    modules.map((m) => ({ module: m.id, migrations: m.migrations })),
    () => nowIso(clock),
    options.beforeMigrate,
  );
  if (applied.length > 0) log.info(`applied ${applied.length} migration(s): ${applied.map((m) => `${m.module}@${m.version}`).join(', ')}`);

  const events = new EventBus();
  const state = new AppState(db);
  const activity = new ActivityLog(db, clock, events);
  const settings = new SettingsStore(db, events, clock, options.deviceSettings ?? null);
  // every toast can be heard by a module (the phone line): the health pulse's toasts go through the same door
  // calm toasts beyond the day's budget are held and summed up (attention.ts); urgent ones always go through
  const notifier = budgetedNotifier(tappedNotifier(options.notifier), { state, clock, settings, activity });
  const ctx: AppContext = {
    db,
    readDb: options.openReadDb ? options.openReadDb() : readOnlyView(db),
    team: options.team ?? SOLO,
    clock,
    paths: options.paths,
    state,
    settings,
    secrets: new SecretStore(options.paths.secretsFile, options.cipher, log, events),
    actions: new ActionQueue(db, clock, events, activity, log, () => settings.section('reverse').autonomy),
    activity,
    events,
    notifications: new NotificationLog(db, clock),
    notifier,
    health: new JobHealth(db, clock, events, activity, notifier),
    demo: new DemoRegistry(db, state),
    log,
    http: options.http,
    platform: options.platform,
    modules,
  };

  const interrupted = ctx.actions.recoverInterrupted();
  if (interrupted > 0) log.warn(`${interrupted} action(s) were interrupted by a restart and marked as failed`);

  for (const module of modules) {
    for (const kind of module.actionKinds?.(ctx) ?? []) ctx.actions.register(kind);
  }
  for (const module of modules) module.init?.(ctx);

  const router = new Router({
    onMutation: (namespace) => events.emit({ type: 'data:changed', namespace }),
    onError: (channel, error) => log.error(`ipc ${channel} failed`, error),
  });
  for (const module of modules) {
    for (const impl of module.ipc?.(ctx) ?? []) router.register(impl);
  }
  return { ctx, router, applied };
}
