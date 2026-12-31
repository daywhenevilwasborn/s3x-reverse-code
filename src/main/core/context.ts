import type { UpdateStatus, ReleaseStatus } from '@shared/contracts/core';
import type { Team } from './team';
import type { ToastInput } from '@shared/toast';
import type { AppInfo } from '@shared/types';
import type { Db } from '../db/connection';
import type { ReadOnlyDb } from '../db/readonly';
import type { MainModule } from '../module-types';
import type { ActionQueue } from './actions';
import type { ActivityLog } from './activity';
import type { JobHealth } from './health';
import type { Clock } from './clock';
import type { DemoRegistry } from './demo';
import type { EventBus } from './events';
import type { Logger } from './logger';
import type { NotificationLog } from './notification-log';
import type { SecretStore } from './secrets';
import type { SettingsStore } from './settings-store';
import type { PageAction, PageState } from '@shared/events';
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
  /** seconds since the last keyboard or mouse input anywhere on the computer (for «пока тебя не было») */
  idleSeconds?(): number;
  setAutostart(enabled: boolean): { applied: boolean; reason?: string };
  /** The debugging port is chosen before Electron is ready, so a flag file next to the data carries the setting. */
  setLink(enabled: boolean): void;
  /** What the debugging port guard sees (absent in tests and while the guard is not running). */
  linkGuard?(): import('@shared/link-guard').LinkStatus | null;
  /** Opens or closes the camera for the app's own page (Settings → app.camera). Absent in tests. */
  setCamera?(enabled: boolean): void;
  windowControl(action: 'minimize' | 'toggleMaximize' | 'toggleFullScreen' | 'close'): void;
  isMaximized(): boolean;
  windowBounds(): import('@shared/contracts/core').WindowBounds | null;
  setWindowBounds(bounds: import('@shared/contracts/core').WindowBounds): void;
  setMousePassThrough(through: boolean): void;
  relaunch(): void;
  /** Opens a page in a hidden browser window and measures it (absent in tests). */
  renderPage?(url: string): Promise<RenderedPage>;
  /** What a visitor gets at an address, on a computer and on a phone (absent in tests). */
  lookAtSite?(url: string, look?: SiteLook): Promise<SiteSight>;
  /** A picture of a page as a visitor sees it, with a frame around the fault (a JPEG; absent in tests). */
  photograph?(url: string, ask: PhotoAsk): Promise<Buffer | null>;
  /** Only whether an address opens in a real browser: its error (a bad certificate…) or null (absent in tests). */
  opensPage?(url: string): Promise<{ error: string | null; url: string }>;
  /** The running shared mode and the updater (absent in tests and in development). */
  teamRuntime?(): TeamRuntime;
  /** The presence floating over every window (absent in tests). */
  presence?: {
    setOverlay(on: boolean): void;
    overlayOn(): boolean;
    overlayMouse(through: boolean): void;
    showMain(): void;
    relay(msg: Record<string, unknown>): void;
    /** A picture of the screen for «посмотри на экран»: the path of the saved file. */
    look(): Promise<{ path: string; width: number; height: number }>;
    /** Saves one camera frame (a JPEG data URL from the app's own page) for «посмотри на меня». */
    frame(dataUrl: string): { path: string };
  };
  /** The browser panel inside REVERSE (absent in tests). */
  browser?: {
    open(url: string): PageState;
    bounds(rect: { x: number; y: number; w: number; h: number } | null): void;
    nav(action: PageAction): PageState;
    state(): PageState;
  };
  /** The page of a webcam's owner on the map's card (absent in tests and in the web demo). */
  cameraSite?: {
    open(url: string, referrer?: string): PageState;
    bounds(rect: { x: number; y: number; w: number; h: number } | null): void;
    nav(action: PageAction): PageState;
  };
}

/** What only the running app knows about the team: whether the shared database opened, and the updater. */
export interface TeamRuntime {
  shared: boolean;
  problem: string | null;
  required: string | null;
  /** the team.json this process was started with */
  started: Team;
  update(): UpdateStatus;
  checkUpdate(): void;
  installUpdate(): void;
  /** the builder of updates (main computer only) */
  release?(): ReleaseStatus | null;
}

/** A page as a visitor meets it: switched-off blocks of the page's code are not in the text, the links and the images. */
export interface PageSight {
  /** the browser's error when the page did not open (ERR_CERT_DATE_INVALID, ERR_NAME_NOT_RESOLVED …), else null */
  error: string | null;
  /** the address that was asked for */
  asked: string;
  /** where it led */
  url: string;
  status: number;
  title: string;
  /** the page's own description (meta) */
  about: string;
  /** the text on the screen */
  text: string;
  /** the page after its scripts ran */
  html: string;
  /** the width the page is laid out in: about 980 on a 390 px phone when there is no phone version */
  width: number;
  /** how tall most of its letters look on that screen, px: 5–7 when a desktop page is shrunk to a phone, 14–17 on a phone page */
  letters: number;
  /** links and buttons a visitor can reach: shown, or in a drop-down of a menu that is shown */
  links: { label: string; url: string }[];
  frames: string[];
  /** file names of images that did not load and leave a hole a visitor sees */
  brokenImages: string[];
  /** the page forbids phones to make its numbers tappable (they do it by themselves otherwise) */
  phoneOff: boolean;
  /** versions really running on the page, not the ones a file name mentions */
  jquery: string | null;
  bootstrap: string | null;
}

export interface SiteSight {
  computer: PageSight;
  phone: PageSight;
  inner: PageSight[];
}

export interface SiteLook {
  /** inner pages to open as well, picked from the first page */
  inner?: (first: PageSight) => string[];
}

/** What to photograph on a page: on which screen, and the words or the picture to find and frame. */
export interface PhotoAsk {
  screen: 'computer' | 'phone';
  text?: string;
  /** the start of a picture's file name */
  image?: string;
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
  /** as an iPhone 12 sees it: 390 × 844, touch, 3× pixels */
  mobile: MobileCheck;
}

export interface MobileCheck {
  overflowX: boolean;
  smallTargets: number;
  /** photos drawn in another shape than they are (object-fit: fill), with an example address */
  stretched?: { count: number; example: string };
  /** photos with fewer pixels than a phone screen needs (blurry or blocky) */
  lowRes?: { count: number; example: string };
  /** visible text smaller than 12 px */
  smallText?: number;
  /** scrolling the page: frames that took over 50 ms, out of all, and the worst one */
  scroll?: { frames: number; slow: number; worstMs: number };
  /** main-thread blocks over 50 ms while the page loaded and scrolled */
  longTasksMs?: number;
  /** full-screen fixed layers that the phone recomposes on every scroll step (canvas, video, blend or blur) */
  heavyFixed?: { count: number; example: string };
}

export interface Notifier {
  /** Shows a toast card (S3X Notify); clicking it navigates to `target`. */
  show(notification: ToastInput): void;
  /** hears every toast (see core/notify-tap.ts); returns the way to stop listening */
  tap?(listener: (notification: ToastInput) => void): () => void;
}

export interface HttpInit extends RequestInit {
  /** the page belongs to a stranger: the connection itself refuses private addresses and hands redirects back (web/public-fetch.ts) */
  publicOnly?: boolean;
}

export type HttpFetch = (url: string, init?: HttpInit) => Promise<Response>;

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
  /** how this computer takes part: solo, or main/member of the shared team (see core/team.ts) */
  readonly team: Team;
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
  /** the pulse of background jobs: a job that breaks says so (toast), instead of stopping silently */
  readonly health: JobHealth;
  readonly demo: DemoRegistry;
  readonly log: Logger;
  readonly http: HttpFetch;
  readonly platform: Platform;
  /** All active modules, core first, then registry order. */
  readonly modules: readonly MainModule[];
}
