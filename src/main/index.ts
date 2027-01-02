import { profiler } from './core/profile';
import { app, BrowserWindow, Menu, net, powerMonitor, safeStorage } from 'electron';
import { startLocalApi, type LocalApi } from './local-api';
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
import { type Cipher } from './core/secrets';
import { openDatabase, type Db } from './db/connection';
import { EventBus } from './core/events';
import { SecretStore } from './core/secrets';
import { readTeam, SOLO, TEAM_TOKEN_SECRET } from './core/team';
import { nodeRunners, ReleaseWatch } from './release-watch';
import { checkVersionFloor, deviceFile, openForTeam, startTeamLoops, teamFile } from './team-runtime';
import { createUpdater, type Updater } from './updater';
import { readOnlyView } from './db/readonly';
import { bridgeIpc } from './ipc/bridge';
import { loadMainModules } from './modules';
import { ElectronNotifier } from './notifier';
import { AgentSignalInbox } from './agent-signals';
import { ToastNotifier } from './toast';
import { startLinkGuard } from './link-guard-runtime';
import { resolveAppPaths } from './paths';
import { ElectronPlatform, LINK_FLAG } from './platform';
import { Scheduler } from './scheduler';
import { hardenApp } from './security';
import { lookAtScreen, saveFrame } from './look';
import { createTray, type TrayHandle } from './tray';
import { createMainWindow, hasInterface, isAppUrl, loadPage, RENDERER_DEV_URL } from './window';
import { PageHeart } from './page-heart';
import { PresenceOverlay } from './overlay';
import { BrowserPanel, CAMERA_SITE } from './browser';
import { loadUiLanguage } from '@renderer/i18n/language';
import { publicFetch } from './web/public-fetch';
import type { HttpFetch } from './core/context';

const safeStorageCipher: Cipher = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => safeStorage.encryptString(plain),
  decrypt: (data) => safeStorage.decryptString(data),
};

let mainWindow: BrowserWindow | null = null;
let heart: PageHeart | null = null;
/**
 * Strangers' pages go through `publicFetch`: it cannot connect to this computer or its network, and it hands a redirect
 * back so that `openPublic` checks where it leads. Electron's net.fetch can do neither (`redirect: 'manual'` ends in
 * «Redirect was cancelled», checked on Electron 44); the other requests that need the bare 3xx go through Node's fetch,
 * everything else stays on net.fetch, which knows the system proxy.
 */
const appFetch: HttpFetch = (url, { publicOnly, ...init } = {}) =>
  publicOnly ? publicFetch(url, init) : init.redirect === 'manual' ? fetch(url, init) : net.fetch(url, init);

let booted: Booted | null = null;
let tray: TrayHandle | null = null;
let scheduler: Scheduler | null = null;
let backupTimer: ReturnType<typeof setInterval> | null = null;
let log: Logger = createLogger();
let quitting = false;
let updater: Updater | null = null;
let stopTeam: (() => void) | null = null;
let releaseWatch: ReleaseWatch | null = null;
let trayNoticeShown = false;
const connections: Db[] = [];

let overlay: PresenceOverlay | null = null;

function send(event: DeskEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(DESK_EVENT_CHANNEL, event);
  // the floating presence reads the same data, so it hears every change too
  overlay?.send(event);
}

function showWindow(target?: NavTarget): void {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = openWindow(true);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  heart?.asked();
  if (target) {
    const deliver = () => send({ type: 'nav:goto', target });
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', deliver);
    else deliver();
  }
}

function openWindow(show: boolean): BrowserWindow {
  // the window's shape follows the look chosen in Settings; a change applies on the next start of the window
  // both chrome looks draw their own window shape (a chrome object, or a rounded panel with a chrome edge)
  const transparent = (booted?.ctx.settings.section('app').skin ?? 'chrome') !== 'classic';
  const win = createMainWindow({ show, transparent });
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
  /** seconds of a processor the page and the graphics card had taken when last asked */
  let worked = { spent: 0, at: 0 };
  const beat = new PageHeart({
    look: () => hasInterface(win),
    // a tenth of a core and more since it was last asked: a stuck page takes next to nothing
    working: () => {
      if (win.isDestroyed()) return false;
      const page = win.webContents.getOSProcessId();
      const spent = app.getAppMetrics().reduce((s, m) => s + (m.pid === page || m.type === 'GPU' ? (m.cpu.cumulativeCPUUsage ?? 0) : 0), 0);
      const now = Date.now();
      const busy = spent - worked.spent > (now - worked.at) / 10_000;
      worked = { spent, at: now };
      return busy;
    },
    load: () => loadPage(win),
    replace: () => {
      if (quitting || win.isDestroyed()) return;
      const now = Date.now();
      replacings.splice(0, replacings.length, ...replacings.filter((t) => now - t < 600_000));
      if (replacings.length >= 2) return log.error('window not made anew: twice in ten minutes already');
      replacings.push(now);
      // the new one first: with no window left the app would quit
      mainWindow = openWindow(win.isVisible());
      win.destroy();
    },
    log,
  });
  heart = beat;
  beat.start();
  win.webContents.on('did-fail-load', (_e, code, what, _url, isMain) => {
    if (isMain) log.warn(`window page failed to load: ${what} (${code})`);
  });
  win.on('closed', () => {
    beat.stop();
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
const replacings: number[] = [];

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

  // which database: this computer's own, or the replica of the team's shared one (team.json, Settings → Команда)
  const team = readTeam(teamFile(paths));
  const token = team.mode === 'shared' ? new SecretStore(paths.secretsFile, safeStorageCipher, log, new EventBus()).get(TEAM_TOKEN_SECRET) : null;
  const opened = openForTeam(paths, team, token, log);
  const db = profiler.wrapDb(opened.db);
  profiler.mark('база открыта');
  profiler.start(join(paths.dataDir, 'perf.json'));
  connections.push(db);
  let required: string | null = null;
  updater = createUpdater(log, () => send({ type: 'data:changed', namespace: 'core' }));
  const platform = new ElectronPlatform(() => mainWindow, log);
  overlay = new PresenceOverlay(log);
  platform.presence = {
    setOverlay: (on) => overlay!.set(on),
    overlayOn: () => overlay!.isOn(),
    overlayMouse: (through) => overlay!.mouse(through),
    showMain: () => showWindow(),
    // file:// pages have an opaque origin, so a BroadcastChannel does not reach the other window: the main process passes it on
    relay: (msg) => send({ type: 'presence:msg', msg }),
    look: () => lookAtScreen(join(paths.dataDir, 'looks')),
    frame: (dataUrl) => saveFrame(join(paths.dataDir, 'looks'), dataUrl),
  };
  const browser = new BrowserPanel(() => mainWindow, send, log);
  platform.browser = {
    open: (url) => browser.open(url),
    bounds: (rect) => browser.bounds(rect),
    nav: (action) => browser.nav(action),
    state: () => browser.state(),
  };
  const cameraSite = new BrowserPanel(() => mainWindow, send, log, CAMERA_SITE);
  platform.cameraSite = {
    open: (url, referrer) => cameraSite.open(url, referrer),
    bounds: (rect) => cameraSite.bounds(rect),
    nav: (action) => cameraSite.nav(action),
  };
  platform.teamRuntime = () => ({
    shared: opened.shared,
    problem: opened.problem,
    required,
    started: team,
    update: () => updater!.status(),
    checkUpdate: () => updater!.check(),
    installUpdate: () => updater!.install(),
    release: () => releaseWatch?.status() ?? null,
  });
  const notifier = new ToastNotifier(
    {
      devUrl: RENDERER_DEV_URL,
      rendererDir: join(__dirname, '../renderer'),
      preload: join(__dirname, '../preload/toast.js'),
      look: () => {
        const app = booted?.ctx.settings.section('app');
        return { skin: app?.skin ?? 'chrome', reducedMotion: app?.reducedMotion ?? false };
      },
    },
    (target) => showWindow(target),
    new ElectronNotifier((target) => showWindow(target), log),
    log,
  );
  booted = boot({
    db,
    clock: systemClock,
    paths,
    cipher: safeStorageCipher,
    log,
    notifier,
    http: appFetch,
    platform,
    modules: loadMainModules(),
    // a computer that could not reach the team database works on nothing but a read-only view (see team-runtime)
    team: opened.shared ? team : opened.problem ? { ...SOLO, role: 'member' } : SOLO,
    ...(opened.shared ? { deviceSettings: { file: deviceFile(paths), inherit: team.role === 'main' } } : {}),
    beforeMigrate: () => snapshotBefore(db, paths, app.getVersion(), new Date(), 'update', log),
    openReadDb: () => {
      // the replica is one file with one connection; the read-only checks still apply to every agent query
      if (opened.shared || opened.problem) return readOnlyView(db);
      const readonly = openDatabase(paths.dbFile, { readonly: true });
      connections.push(readonly);
      return readOnlyView(readonly);
    },
  });
  const { ctx, router } = booted;

  // the debugging port has no password: watch who connects, check how the app was started, close it when unused
  const linkGuard = startLinkGuard(ctx, log, {
    flagOn: existsSync(join(app.getPath('appData'), DATA_DIR_NAME, LINK_FLAG)),
    closeLink: () => {
      try {
        ctx.settings.update('app', { llivelLink: false });
      } catch (error) {
        log.warn('link guard: settings not saved', error);
      }
      platform.setLink(false);
      platform.relaunch();
    },
  });
  platform.linkGuard = () => linkGuard.status();
  app.once('will-quit', () => linkGuard.stop());

  // Claude Code sessions on this computer say here when they finish or need an answer
  const agentSignals = new AgentSignalInbox(join(app.getPath('userData'), 'agent-signals'), notifier, log);
  agentSignals.start();
  app.once('will-quit', () => agentSignals.stop());

  bridgeIpc(router, isAppUrl, log);
  ctx.events.addSink((event) => {
    send(event);
    if (event.type === 'actions:changed' || event.type === 'signals:received' || (event.type === 'data:changed' && event.namespace === 'signals')) {
      refreshTray();
    }
  });

  // updates: the feed address is a team setting; the release signal in the shared database checks at once
  const configureUpdates = (): void => {
    const t = ctx.settings.section('team');
    updater?.configure(t.updateFeedUrl, t.updateEveryMin);
  };
  configureUpdates();
  // the tray and the notifications speak the interface language too
  const speak = () => void loadUiLanguage(ctx.settings.section('app').uiLanguage).then(refreshTray, (error: unknown) => log.warn('interface language failed to load', error));
  speak();
  ctx.events.on('settings:changed', ({ section }) => {
    if (section === 'team') configureUpdates();
    if (section === 'app') speak();
  });
  required = checkVersionFloor(ctx, opened, app.getVersion());
  stopTeam = startTeamLoops(ctx, opened, app.getVersion(), (version) => {
    log.info(`team: version ${version} was published, checking for the update now`);
    updater?.check();
  });
  // the main computer builds every new main and publishes it (no release.env = stays off)
  if (!opened.problem && team.role === 'main') {
    releaseWatch = new ReleaseWatch({
      envFile: join(paths.dataDir, 'release.env'),
      stateFile: join(paths.dataDir, 'release-watch.json'),
      logFile: join(paths.dataDir, 'release-build.log'),
      now: () => new Date(),
      http: (url, init) => net.fetch(url, init),
      ...nodeRunners(),
      log: { info: (m) => log.info(m), warn: (m, e) => log.warn(m, e) },
      notify: (title, body) => ctx.notifier.show({ title, body, kind: 'signals', tone: 'new' }),
    });
    releaseWatch.start();
  }

  platform.setCamera(ctx.settings.section('app').camera);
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

  if (required || opened.problem) {
    // too old for the shared data, or no shared data at all: look, but do not work (no agents, no mail, no routines)
    log.warn(required ? `team: this app is older than the shared database allows (needs ${required}); waiting for the update` : `team: ${opened.problem}`);
    booted.ctx.notifier.show({ title: 'REVERSE', body: required ? `Нужна версия ${required}: обновление скачивается, потом перезапуск` : String(opened.problem) });
    if (required) updater?.check();
    return;
  }
  for (const module of ctx.modules) {
    try {
      module.start?.(ctx);
    } catch (error) {
      log.error(`module ${module.id} failed to start`, error);
    }
  }
  scheduler = new Scheduler(ctx);
  scheduler.start();
  profiler.mark('модули запущены');
  // the door for Claude Code (local-api.ts): read-only tools and proposals, 127.0.0.1 with a token
  void startLocalApi(ctx)
    .then((door) => {
      localApi = door;
      log.info(`local api on 127.0.0.1:${door.port}`);
    })
    .catch((error: unknown) => log.warn('local api failed to start', error));
  const mirror = defaultMirrorDir();
  let backingUp = false;
  const backup = async (): Promise<void> => {
    // a backup that silently stopped is found only on the day it is needed: say it
    const failed: string[] = [];
    const watch: typeof log = {
      debug: (m, e) => log.debug(m, e),
      info: (m, e) => log.info(m, e),
      error: (m, e) => log.error(m, e),
      registerSecret: (v) => log.registerSecret(v),
      warn: (m, e) => {
        failed.push(`${m}: ${e instanceof Error ? e.message : String(e ?? '')}`);
        log.warn(m, e);
      },
    };
    // a copy still being written is not started twice (the 6-hour timer, a slow disk)
    if (backingUp) return;
    backingUp = true;
    try {
      await autoBackup(db, paths, app.getVersion(), new Date(), watch);
      await mirrorBackups(paths, mirror, watch);
    } finally {
      backingUp = false;
    }
    if (failed.length) ctx.health.fail('backup', 'ежедневная копия базы', { error: failed.join('; ').slice(0, 200), hint: 'проверь место на диске C и папку D:/S3X_Backups' });
    else ctx.health.ok('backup', 'ежедневная копия базы');
  };
  void backup();
  backupTimer = setInterval(() => void backup(), 6 * 3_600_000);
  powerMonitor.on('resume', () => scheduler?.tick());
  powerMonitor.on('shutdown', () => log.info('windows is shutting down'));
}

let localApi: LocalApi | null = null;

async function shutdown(): Promise<void> {
  profiler.stop(booted ? join(booted.ctx.paths.dataDir, 'perf.json') : undefined);
  log.info('shutting down');
  if (backupTimer) clearInterval(backupTimer);
  stopTeam?.();
  releaseWatch?.stop();
  updater?.stop();
  // windows go first: a page that keeps asking for data after the database is closed only fills the log with errors
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.destroy();
  }
  scheduler?.stop();
  localApi?.close();
  localApi = null;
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

  // a stray throw in a background callback (a bad redirect, a dropped socket) goes to the log, not to a crash dialog that stops every loop
  process.on('uncaughtException', (e) => log.error('uncaught exception', { error: e instanceof Error ? (e.stack ?? e.message) : String(e) }));
  process.on('unhandledRejection', (e) => log.warn('unhandled rejection', { error: e instanceof Error ? e.message : String(e) }));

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
  app.on('child-process-gone', (_event, details) => log.warn(`child process gone: ${details.type} ${details.reason} (${details.serviceName ?? details.name ?? '?'}, code ${details.exitCode})`));

  app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      log.error('fatal startup error', error);
      app.exit(1);
    });
}
