import type { Team } from '../core/team';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Contract } from '@shared/ipc';
import type { WindowBounds } from '@shared/contracts/core';
import type { NavTarget } from '@shared/types';
import { boot, type Booted } from '../core/bootstrap';
import { ManualClock } from '../core/clock';
import type { AppPaths, FileFilter, HttpFetch, Notifier, Platform } from '../core/context';
import { silentLogger } from '../core/logger';
import { fakeCipher } from '../core/secrets';
import { openMemoryDatabase, type Db } from '../db/connection';
import { routerClient, type RouterClient } from '../ipc/client';
import { loadMainModules } from '../modules';

/** Records platform calls instead of touching the OS. */
export class StubPlatform implements Platform {
  readonly opened: string[] = [];
  readonly openedPaths: string[] = [];
  readonly copied: string[] = [];
  nextOpenFiles: string[] = [];
  nextSaveFile: string | null = null;
  nextFolder: string | null = null;
  confirmAnswer = true;
  maximized = false;
  readonly windowCalls: string[] = [];
  autostart = false;

  async openExternal(url: string): Promise<void> {
    this.opened.push(url);
  }
  async openPath(path: string): Promise<void> {
    this.openedPaths.push(path);
  }
  showItemInFolder(path: string): void {
    this.openedPaths.push(`folder:${path}`);
  }
  copyText(text: string): void {
    this.copied.push(text);
  }
  async pickOpenFiles(_options: { title: string; filters?: FileFilter[]; multiple?: boolean }): Promise<string[]> {
    return this.nextOpenFiles;
  }
  async pickSaveFile(_options: { title: string; defaultName: string; filters?: FileFilter[] }): Promise<string | null> {
    return this.nextSaveFile;
  }
  async pickFolder(_options: { title: string }): Promise<string | null> {
    return this.nextFolder;
  }
  async confirm(): Promise<boolean> {
    return this.confirmAnswer;
  }
  appInfo() {
    return { name: 'S3X REVERSE', version: '0.0.0-test', electron: '-', chrome: '-', node: process.versions.node, platform: process.platform, arch: process.arch, isPackaged: false };
  }
  setAutostart(enabled: boolean) {
    this.autostart = enabled;
    return { applied: true };
  }
  link = false;
  setLink(enabled: boolean): void {
    this.link = enabled;
  }
  windowControl(action: 'minimize' | 'toggleMaximize' | 'toggleFullScreen' | 'close'): void {
    this.windowCalls.push(action);
    if (action === 'toggleMaximize' || action === 'toggleFullScreen') this.maximized = !this.maximized;
  }
  isMaximized(): boolean {
    return this.maximized;
  }
  bounds: WindowBounds = { x: 0, y: 0, width: 1320, height: 840 };
  passThrough = false;
  windowBounds(): WindowBounds | null {
    return this.bounds;
  }
  setWindowBounds(bounds: WindowBounds): void {
    this.bounds = bounds;
  }
  setMousePassThrough(through: boolean): void {
    this.passThrough = through;
  }
  relaunch(): void {
    this.windowCalls.push('relaunch');
  }
}

export class RecordingNotifier implements Notifier {
  readonly shown: { title: string; body: string; target?: NavTarget }[] = [];
  show(notification: { title: string; body: string; target?: NavTarget }): void {
    this.shown.push(notification);
  }
}

export interface HttpCall {
  url: string;
  init: RequestInit | undefined;
}

/** fetch() stand-in: every request is recorded and answered by `handler` (default: 503). */
export class HttpStub {
  readonly calls: HttpCall[] = [];
  handler: (url: string, init?: RequestInit) => Response | Promise<Response> = () => new Response('unavailable', { status: 503 });

  readonly fetch: HttpFetch = async (url, init) => {
    this.calls.push({ url, init });
    return this.handler(url, init);
  };
}

export interface TestApp extends Booted {
  clock: ManualClock;
  platform: StubPlatform;
  notifier: RecordingNotifier;
  http: HttpStub;
  paths: AppPaths;
  client<C extends Contract>(contract: C): RouterClient<C>;
  close(): void;
}

/**
 * Boots the real core + modules against an in-memory SQLite database.
 * `now` is interpreted in local time (no `Z`), like the app's clock. `plainSettings` keeps every setting at the app's default.
 */
export function createTestApp(options: { now?: string; modules?: readonly string[]; plainSettings?: boolean; team?: Team; db?: Db } = {}): TestApp {
  const dir = mkdtempSync(join(tmpdir(), 's3x-reverse-test-'));
  const paths: AppPaths = {
    userData: dir,
    dataDir: dir,
    dbFile: join(dir, 'desk.db'),
    themeFile: join(dir, 'theme.json'),
    personaFile: join(dir, 'persona.md'),
    secretsFile: join(dir, 'secrets.json'),
    logFile: join(dir, 'desk.log'),
  };
  // two test apps on one database = two computers of the shared team
  const db = options.db ?? openMemoryDatabase();
  const clock = new ManualClock(options.now ?? '2026-10-15T10:00:00');
  const platform = new StubPlatform();
  const notifier = new RecordingNotifier();
  const http = new HttpStub();
  const booted = boot({
    db,
    clock,
    paths,
    cipher: fakeCipher,
    log: silentLogger,
    notifier,
    http: http.fetch,
    platform,
    modules: loadMainModules(options.modules),
    ...(options.team ? { team: options.team } : {}),
  });
  // the app's own default is one message per lead and no reminders; most tests exercise follow-ups, so they get +4 / +9 unless asked for the plain defaults
  if (!options.plainSettings) booted.ctx.settings.update('outreach', { followUpOffsets: [4, 9] });
  return {
    ...booted,
    clock,
    platform,
    notifier,
    http,
    paths,
    client: (contract) => routerClient(booted.router, contract),
    close: () => {
      for (const module of booted.ctx.modules) void module.stop?.();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
