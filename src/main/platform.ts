import type { TeamRuntime } from './core/context';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND } from '@shared/brand';
import type { WindowBounds } from '@shared/contracts/core';
import { app, BrowserWindow, clipboard, dialog, powerMonitor, shell, type OpenDialogOptions, type SaveDialogOptions } from 'electron';
import type { Platform } from './core/context';
import type { Logger } from './core/logger';
import { renderPage } from './page-render';
import { openExternalSafely, setCameraAllowed } from './security';

/** Presence of this file in the data folder opens the debugging port at the next start. */
export const LINK_FLAG = 'llivel-link';

/** Electron implementation of the platform services used by modules. */
export class ElectronPlatform implements Platform {
  /** set by main/index.ts once the database (team or own) is open */
  teamRuntime?: () => TeamRuntime;
  /** set by main/index.ts: the floating presence window */
  presence?: import('./core/context').Platform['presence'];
  /** set by main/index.ts: the guard of the debugging port */
  linkGuard?: () => import('@shared/link-guard').LinkStatus | null;
  /** set by main/index.ts: the browser panel inside the main window */
  browser?: import('./core/context').Platform['browser'];

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly log: Logger,
  ) {}

  async openExternal(url: string): Promise<void> {
    await openExternalSafely(url);
  }

  renderPage(url: string) {
    return renderPage(url, this.log);
  }

  async openPath(path: string): Promise<void> {
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
  }

  showItemInFolder(path: string): void {
    shell.showItemInFolder(path);
  }

  copyText(text: string): void {
    clipboard.writeText(text);
  }

  async pickOpenFiles(options: { title: string; filters?: { name: string; extensions: string[] }[]; multiple?: boolean }): Promise<string[]> {
    const dialogOptions: OpenDialogOptions = {
      title: options.title,
      properties: options.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      ...(options.filters ? { filters: options.filters } : {}),
    };
    const win = this.getWindow();
    const result = win ? await dialog.showOpenDialog(win, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
    return result.canceled ? [] : result.filePaths;
  }

  async pickSaveFile(options: { title: string; defaultName: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null> {
    const dialogOptions: SaveDialogOptions = {
      title: options.title,
      defaultPath: options.defaultName,
      ...(options.filters ? { filters: options.filters } : {}),
    };
    const win = this.getWindow();
    const result = win ? await dialog.showSaveDialog(win, dialogOptions) : await dialog.showSaveDialog(dialogOptions);
    return result.canceled || !result.filePath ? null : result.filePath;
  }

  async pickFolder(options: { title: string }): Promise<string | null> {
    const dialogOptions: OpenDialogOptions = { title: options.title, properties: ['openDirectory', 'createDirectory'] };
    const win = this.getWindow();
    const result = win ? await dialog.showOpenDialog(win, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  }

  async confirm(options: { title: string; message: string; detail?: string; confirmLabel: string; cancelLabel: string }): Promise<boolean> {
    const boxOptions = {
      type: 'warning' as const,
      buttons: [options.cancelLabel, options.confirmLabel],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: options.title,
      message: options.message,
      ...(options.detail ? { detail: options.detail } : {}),
    };
    const win = this.getWindow();
    const result = win ? await dialog.showMessageBox(win, boxOptions) : await dialog.showMessageBox(boxOptions);
    return result.response === 1;
  }

  idleSeconds(): number {
    return powerMonitor.getSystemIdleTime();
  }

  appInfo() {
    return {
      name: BRAND.name,
      version: app.getVersion(),
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      isPackaged: app.isPackaged,
    };
  }

  setAutostart(enabled: boolean): { applied: boolean; reason?: string } {
    if (!app.isPackaged) return { applied: false, reason: 'dev' };
    if (process.platform !== 'win32' && process.platform !== 'darwin') return { applied: false, reason: 'platform' };
    // the portable build runs from a temp folder; register the original exe instead
    const exe = process.env['PORTABLE_EXECUTABLE_FILE'] || process.execPath;
    app.setLoginItemSettings({ openAtLogin: enabled, path: exe, args: ['--hidden'] });
    this.log.info(`autostart ${enabled ? 'enabled' : 'disabled'}`);
    return { applied: true };
  }

  setCamera(enabled: boolean): void {
    setCameraAllowed(enabled);
    this.log.info(`camera ${enabled ? 'allowed' : 'closed'}`);
  }

  setLink(enabled: boolean): void {
    const flag = join(app.getPath('userData'), LINK_FLAG);
    if (enabled) writeFileSync(flag, '9222', 'utf8');
    else rmSync(flag, { force: true });
    this.log.info(`llivel link ${enabled ? 'on' : 'off'} (applies after restart)`);
  }

  windowControl(action: 'minimize' | 'toggleMaximize' | 'close'): void {
    const win = this.getWindow();
    if (!win) return;
    if (action === 'minimize') win.minimize();
    else if (action === 'toggleMaximize') {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else win.close();
  }

  isMaximized(): boolean {
    return this.getWindow()?.isMaximized() ?? false;
  }

  windowBounds(): WindowBounds | null {
    return this.getWindow()?.getBounds() ?? null;
  }

  setWindowBounds(bounds: WindowBounds): void {
    const win = this.getWindow();
    if (!win || win.isMaximized() || win.isFullScreen()) return;
    win.setBounds(bounds);
  }

  setMousePassThrough(through: boolean): void {
    const win = this.getWindow();
    if (!win) return;
    // forward: the page still sees the mouse move, so it can take the clicks back when the mouse returns to the panel
    win.setIgnoreMouseEvents(through && !win.isMaximized(), { forward: true });
  }

  relaunch(): void {
    app.relaunch();
    app.exit(0);
  }
}
