import { app } from 'electron';
import type { UpdateStatus } from '@shared/contracts/core';
import type { Logger } from './core/logger';

/**
 * Automatic updates: electron-updater reads `latest.yml` from the team's update feed (Settings → Команда), downloads
 * a newer installer in the background and offers a restart. Checks every few minutes; the shared database's release
 * signal calls `check()` at once. Off in development and while no feed address is set.
 */
export interface Updater {
  status(): UpdateStatus;
  check(): void;
  install(): void;
  /** the feed address or the period changed in the settings */
  configure(feed: string, everyMin: number): void;
  stop(): void;
}

export function createUpdater(log: Logger, onChange: (s: UpdateStatus) => void): Updater {
  let state: UpdateStatus = { status: 'off', version: null, percent: 0, error: null, checkedAt: null };
  let timer: ReturnType<typeof setInterval> | null = null;
  let feed = '';
  const set = (patch: Partial<UpdateStatus>): void => {
    state = { ...state, ...patch };
    onChange(state);
  };

  // electron-updater only works in a packaged app; in development everything here is a no-op
  type AU = typeof import('electron-updater').autoUpdater;
  let au: AU | null = null;
  const load = (): AU | null => {
    if (!app.isPackaged) return null;
    if (au) return au;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    au = (require('electron-updater') as typeof import('electron-updater')).autoUpdater;
    au.autoDownload = true;
    au.autoInstallOnAppQuit = true;
    au.allowPrerelease = true;
    au.logger = { info: (m: unknown) => log.info(`update: ${String(m)}`), warn: (m: unknown) => log.warn(`update: ${String(m)}`), error: (m: unknown) => log.warn(`update: ${String(m)}`), debug: () => undefined } as never;
    au.on('checking-for-update', () => set({ status: 'checking', error: null }));
    au.on('update-not-available', () => set({ status: 'idle', checkedAt: new Date().toISOString() }));
    au.on('update-available', (info) => set({ status: 'downloading', version: info.version, percent: 0, checkedAt: new Date().toISOString() }));
    au.on('download-progress', (p) => set({ status: 'downloading', percent: Math.round(p.percent) }));
    au.on('update-downloaded', (info) => set({ status: 'ready', version: info.version, percent: 100 }));
    au.on('error', (e) => set({ status: 'error', error: String(e?.message ?? e).slice(0, 200) }));
    return au;
  };

  const check = (): void => {
    const u = load();
    if (!u || !feed || state.status === 'downloading' || state.status === 'ready') return;
    u.checkForUpdates().catch((e: unknown) => set({ status: 'error', error: String(e instanceof Error ? e.message : e).slice(0, 200) }));
  };

  return {
    status: () => state,
    check,
    install: () => {
      const u = load();
      if (u && state.status === 'ready') u.quitAndInstall(true, true);
    },
    configure: (url, everyMin) => {
      const clean = url.replace(/\/+$/, '');
      if (timer) clearInterval(timer);
      timer = null;
      feed = clean;
      const u = load();
      if (!u || !clean) {
        set({ status: 'off' });
        return;
      }
      u.setFeedURL({ provider: 'generic', url: clean });
      if (state.status === 'off') set({ status: 'idle' });
      timer = setInterval(check, Math.max(1, everyMin) * 60_000);
      setTimeout(check, 8_000);
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
