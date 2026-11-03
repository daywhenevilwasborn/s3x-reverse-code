import { app, BrowserWindow, Menu, net, powerMonitor, safeStorage } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND, DATA_DIR_NAME } from '@shared/brand';
import { DESK_EVENT_CHANNEL, type DeskEvent } from '@shared/events';
import type { NavTarget } from '@shared/types';
import { ru } from '@renderer/i18n/ru';
import { applyPendingRestore, autoBackup, defaultMirrorDir, mirrorBackups, snapshotBefore } from './core/backup';
import { boot, type Booted } from './core/bootstrap';
import { systemClock } from './core/clock';
import { createLogger, type Logger } from './core/logger';
import type { Cipher } from './core/secrets';
import { openDatabase, type Db } from './db/connection';
import { readOnlyView } from './db/readonly';
import { bridgeIpc } from './ipc/bridge';
import { loadMainModules } from './modules';
import { ElectronNotifier } from './notifier';
import { ToastNotifier } from './toast';
import { resolveAppPaths } from './paths';
import { ElectronPlatform, LINK_FLAG } from './platform';
import { Scheduler } from './scheduler';
import { hardenApp } from './security';
import { createTray, type TrayHandle } from './tray';
import { createMainWindow, isAppUrl, RENDERER_DEV_URL } from './window';

const safeStorageCipher: Cipher = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => safeStorage.encryptString(plain),
  decrypt: (data) => safeStorage.decryptString(data),
};

let mainWindow: BrowserWindow | null = null;
let booted: Booted | null = null;
let tray: TrayHandle | null = null;
let scheduler: Scheduler | null = null;
let backupTimer: ReturnType<typeof setInterval> | null = null;
let log: Logger = createLogger();
let quitting = false;
let trayNoticeShown = false;
const connections: Db[] = [];

function send(event: DeskEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(DESK_EVENT_CHANNEL, event);
}

function showWindow(target?: NavTarget): void {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = openWindow(true);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (target) {
    const deliver = () => send({ type: 'nav:goto', target });
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', deliver);
    else deliver();
  }
}

function openWindow(show: boolean): BrowserWindow {
  const win = createMainWindow({ show });
  win.on('close', (event) => {
    const closeToTray = booted?.ctx.settings.section('app').closeToTray ?? false;
    if (!quitting && closeToTray) {
      event.preventDefault();
      win.hide();
      if (!trayNoticeShown) {
        trayNoticeShown = true;
        booted?.ctx.notifier.show({ title: ru.tray.hiddenTitle, body: ru.tray.hiddenBody });
      }
    }
  });
  const sendState = () => send({ type: 'window:state', maximized: win.isMaximized() });
  win.on('show', refreshTray);
  win.on('hide', refreshTray);
  win.on('maximize', sendState);
  win.on('unmaximize', sendState);
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  // a frozen or crashed page heals itself: the window reloads instead of staying blank (at most 3 times in 10 minutes)
  const recover = (why: string): void => {
    if (quitting || win.isDestroyed()) return;
    const now = Date.now();
    recoveries.splice(0, recoveries.length, ...recoveries.filter((t) => now - t < 600_000));
    if (recoveries.length >= 3) {
      log.error(`window not reloaded after ${why}: three reloads in ten minutes already`);
      return;
    }
    recoveries.push(now);
    log.warn(`window reloads after ${why}`);
    setTimeout(() => {
      if (!win.isDestroyed()) win.webContents.reload();
    }, 800);
  };
  win.webContents.on('render-process-gone', (_e, details) => {
    log.error(`renderer gone: ${details.reason} (exit ${details.exitCode})`);
    if (details.reason !== 'clean-exit') recover(`renderer ${details.reason}`);
  });
  let frozen: ReturnType<typeof setTimeout> | null = null;
  win.on('unresponsive', () => {
    log.warn('window unresponsive');
    frozen = setTimeout(() => recover('a freeze of 15 s'), 15_000);
  });
  win.on('responsive', () => {
    if (frozen) clearTimeout(frozen);
    frozen = null;
  });
  return win;
}
const recoveries: number[] = [];

function refreshTray(): void {
  if (!booted || !tray) return;
  const { ctx } = booted;
  let unread = 0;
  try {
    unread = (ctx.db.prepare('SELECT COUNT(*) AS n FROM signals WHERE read = 0').get() as { n: number }).n;
  } catch {
    unread = 0; // signals module disabled
  }
  tray.update({ pending: ctx.actions.pendingCount(), unreadSignals: unread, windowVisible: !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() });
}

async function start(): Promise<void> {
  // the product was renamed; the data folder keeps its first name so nothing has to be moved
  app.setPath('userData', join(app.getPath('appData'), DATA_DIR_NAME));
  const paths = resolveAppPaths(app.getPath('userData'));
  log = createLogger({ file: paths.logFile, level: app.isPackaged ? 'info' : 'debug' });
  log.info(`starting ${BRAND.name} ${app.getVersion()} (electron ${process.versions.electron}), data: ${paths.dataDir}`);
  applyPendingRestore(paths, log);
  hardenApp(isAppUrl, log);

  const db = openDatabase(paths.dbFile);
  connections.push(db);
  booted = boot({
    db,
    clock: systemClock,
    paths,
    cipher: safeStorageCipher,
    log,
    notifier: new ToastNotifier(
      { devUrl: RENDERER_DEV_URL, rendererDir: join(__dirname, '../renderer'), preload: join(__dirname, '../preload/toast.js') },
      (target) => showWindow(target),
      new ElectronNotifier((target) => showWindow(target), log),
      log,
    ),
    http: (url, init) => net.fetch(url, init),
    platform: new ElectronPlatform(() => mainWindow, log),
    modules: loadMainModules(),
    beforeMigrate: () => snapshotBefore(db, paths, app.getVersion(), new Date(), 'update', log),
    openReadDb: () => {
      const readonly = openDatabase(paths.dbFile, { readonly: true });
      connections.push(readonly);
      return readOnlyView(readonly);
    },
  });
  const { ctx, router } = booted;

  bridgeIpc(router, isAppUrl, log);
  ctx.events.addSink((event) => {
    send(event);
    if (event.type === 'actions:changed' || event.type === 'signals:received' || (event.type === 'data:changed' && event.namespace === 'signals')) {
      refreshTray();
    }
  });

  const hidden = process.argv.includes('--hidden') || ctx.settings.section('app').startHidden;
  mainWindow = openWindow(!hidden);
  tray = createTray({
    open: () => showWindow(),
    openPending: () => showWindow({ screen: 'signals', tab: 'pending' }),
    openSignals: () => showWindow({ screen: 'signals', tab: 'inbox' }),
    quit: () => {
      quitting = true;
      app.quit();
    },
  });
  refreshTray();

  for (const module of ctx.modules) {
    try {
      module.start?.(ctx);
    } catch (error) {
      log.error(`module ${module.id} failed to start`, error);
    }
  }
  scheduler = new Scheduler(ctx);
  scheduler.start();
  const mirror = defaultMirrorDir();
  const backup = () => {
    autoBackup(db, paths, app.getVersion(), new Date(), log);
    mirrorBackups(paths, mirror, log);
  };
  backup();
  backupTimer = setInterval(backup, 6 * 3_600_000);
  powerMonitor.on('resume', () => scheduler?.tick());
  powerMonitor.on('shutdown', () => log.info('windows is shutting down'));
}

async function shutdown(): Promise<void> {
  log.info('shutting down');
  if (backupTimer) clearInterval(backupTimer);
  // windows go first: a page that keeps asking for data after the database is closed only fills the log with errors
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.destroy();
  }
  scheduler?.stop();
  for (const module of booted?.ctx.modules ?? []) {
    try {
      await module.stop?.();
    } catch (error) {
      log.warn(`module ${module.id} failed to stop`, error);
    }
  }
  tray?.destroy();
  for (const db of connections.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
}

// Llivel's window into the running app: switched on in settings, bound to this computer only
if (existsSync(join(app.getPath('appData'), DATA_DIR_NAME, LINK_FLAG))) app.commandLine.appendSwitch('remote-debugging-port', /^\d{4,5}$/.test(process.env['REVERSE_DEBUG_PORT'] ?? '') ? process.env['REVERSE_DEBUG_PORT']! : '9222');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId('com.s3x.desk');
  // UI language is Russian: date/time inputs and Intl defaults follow it
  app.commandLine.appendSwitch('lang', 'ru');
  Menu.setApplicationMenu(null);

  app.on('second-instance', () => showWindow());
  app.on('before-quit', () => {
    if (!quitting) log.info('quit requested');
    quitting = true;
  });
  app.on('window-all-closed', () => {
    // with close-to-tray the window is only hidden, so reaching this means a real close
    app.quit();
  });
  app.on('will-quit', (event) => {
    if (connections.length === 0) return;
    event.preventDefault();
    void shutdown().finally(() => app.quit());
  });
  app.on('child-process-gone', (_event, details) => log.warn(`child process gone: ${details.type} ${details.reason}`));

  app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      log.error('fatal startup error', error);
      app.exit(1);
    });
}
