import type { ToastInput } from '@shared/toast';
import type { AppInfo } from '@shared/types';
import type { Db } from '../db/connection';
import type { ReadOnlyDb } from '../db/readonly';
import type { MainModule } from '../module-types';
import type { ActionQueue } from './actions';
import type { ActivityLog } from './activity';
import type { Clock } from './clock';
import type { DemoRegistry } from './demo';
import type { EventBus } from './events';
import type { Logger } from './logger';
import type { NotificationLog } from './notification-log';
import type { SecretStore } from './secrets';
import type { SettingsStore } from './settings-store';
import type { AppState } from './state';

export interface FileFilter {
  name: string;
  extensions: string[];
}

/** Electron-specific services, injected so modules stay testable (tests use a stub). */
export interface Platform {
  /** Opens an http(s) URL in the default browser. Rejects anything else. */
  openExternal(url: string): Promise<void>;
  /** Opens a local file with its default application. */
  openPath(path: string): Promise<void>;
  showItemInFolder(path: string): void;
  copyText(text: string): void;
  pickOpenFiles(options: { title: string; filters?: FileFilter[]; multiple?: boolean }): Promise<string[]>;
  pickSaveFile(options: { title: string; defaultName: string; filters?: FileFilter[] }): Promise<string | null>;
  pickFolder(options: { title: string }): Promise<string | null>;
  /** Native confirmation dialog for destructive local operations (restore backup, change data folder). */
  confirm(options: { title: string; message: string; detail?: string; confirmLabel: string; cancelLabel: string }): Promise<boolean>;
  appInfo(): Omit<AppInfo, 'dataDir'>;
  setAutostart(enabled: boolean): { applied: boolean; reason?: string };
  /** The debugging port is chosen before Electron is ready, so a flag file next to the data carries the setting. */
  setLink(enabled: boolean): void;
  windowControl(action: 'minimize' | 'toggleMaximize' | 'close'): void;
  isMaximized(): boolean;
  relaunch(): void;
  /** Opens a page in a hidden browser window and measures it (absent in tests). */
  renderPage?(url: string): Promise<RenderedPage>;
}

/** What a real browser saw when it opened a page: the drawn HTML and a few measurements. */
export interface RenderedPage {
  /** the page after its scripts ran */
  html: string;
  finalUrl: string;
  /** errors the page wrote to the console */
  consoleErrors: string[];
  /** requests that failed (status 0 = no answer) */
  failedRequests: { url: string; status: number }[];
  requestCount: number;
  /** bytes the page pulled in (approximate) */
  transferBytes: number;
  /** largest contentful paint and layout shift, as measured on this computer */
  lcpMs: number | null;
  cls: number;
  domNodes: number;
  images: { total: number; broken: number; oversized: number };
  /** at a phone width (390 px) */
  mobile: { overflowX: boolean; smallTargets: number };
}

export interface Notifier {
  /** Shows a toast card (S3X Notify); clicking it navigates to `target`. */
  show(notification: ToastInput): void;
}

export type HttpFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface AppPaths {
  /** Electron userData (holds `location.json` when the data folder was moved). */
  userData: string;
  /** Folder with the database, theme, persona and secrets. */
  dataDir: string;
  dbFile: string;
  themeFile: string;
  personaFile: string;
  secretsFile: string;
  logFile: string;
}

/** Everything a module gets from the core. */
export interface AppContext {
  readonly db: Db;
  readonly readDb: ReadOnlyDb;
  readonly clock: Clock;
  readonly paths: AppPaths;
  readonly state: AppState;
  readonly settings: SettingsStore;
  readonly secrets: SecretStore;
  readonly actions: ActionQueue;
  readonly activity: ActivityLog;
  readonly events: EventBus;
  readonly notifications: NotificationLog;
  readonly notifier: Notifier;
  readonly demo: DemoRegistry;
  readonly log: Logger;
  readonly http: HttpFetch;
  readonly platform: Platform;
  /** All active modules, core first, then registry order. */
  readonly modules: readonly MainModule[];
}
