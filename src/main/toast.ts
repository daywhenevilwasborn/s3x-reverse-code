import { BrowserWindow, ipcMain, screen } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tr } from '@renderer/i18n/language';
import { cardBox, pushToast, stackToasts, toastSpec, TOAST_SIZE, type ToastInput } from '@shared/toast';
import type { NavTarget } from '@shared/types';
import type { Notifier } from './core/context';
import type { Logger } from './core/logger';

const LIFETIME_MS = 7000;

interface Live {
  win: BrowserWindow;
  target: NavTarget | undefined;
  timer: NodeJS.Timeout;
  /** the window's size; `capR` (chrome cards) lines the capsules up in one column */
  size: { width: number; height: number; capR?: number };
}

/**
 * Custom notifications: a frameless, transparent, always-on-top window per toast (S3X Notify
 * skin), stacked bottom-right, at most three. A click opens the related entity. If a window cannot
 * be created or loaded, the toast falls back to the native notification. In the chrome skin each
 * toast is a chrome card of its kind's family (shared/toast.ts), its window sized to the card.
 */
export class ToastNotifier implements Notifier {
  private stack: Live[] = [];

  constructor(
    private readonly options: {
      devUrl: string | undefined;
      rendererDir: string;
      preload: string;
      /** the app's look now (Settings → Вид) and whether motion is reduced: read for every toast */
      look: () => { skin: 'chrome' | 'chrome-thin' | 'classic'; reducedMotion: boolean };
    },
    private readonly onClick: (target?: NavTarget) => void,
    private readonly fallback: Notifier,
    private readonly log: Logger,
  ) {
    ipcMain.on('toast:click', (event) => {
      const toast = this.stack.find((t) => t.win.webContents.id === event.sender.id);
      if (!toast) return;
      this.close(toast);
      this.onClick(toast.target);
    });
    ipcMain.on('toast:dismiss', (event) => {
      const toast = this.stack.find((t) => t.win.webContents.id === event.sender.id);
      if (toast) this.close(toast);
    });
  }

  private pageUrl(input: ToastInput, chrome: boolean, reducedMotion: boolean): string {
    const spec = toastSpec(input);
    const query = new URLSearchParams({
      tone: spec.tone,
      label: tr(spec.label),
      title: tr(spec.title),
      meta: tr(spec.meta),
      skin: chrome ? 'chrome' : 'classic',
      look: spec.look,
      alarm: spec.alarm ? '1' : '',
      waiting: spec.waiting ? '1' : '',
      life: String(LIFETIME_MS),
      motion: reducedMotion ? 'reduced' : '',
    }).toString();
    if (this.options.devUrl) return `${this.options.devUrl.replace(/\/$/, '')}/toast/toast.html?${query}`;
    return `${pathToFileURL(join(this.options.rendererDir, 'toast', 'toast.html')).href}?${query}`;
  }

  show(input: ToastInput): void {
    try {
      this.open(input);
    } catch (error) {
      this.log.warn('toast window failed, using the native notification', error);
      this.fallback.show(input);
    }
  }

  private open(input: ToastInput): void {
    const { skin, reducedMotion } = this.options.look();
    const chrome = skin !== 'classic';
    const size = chrome ? cardBox(toastSpec(input).look) : { ...TOAST_SIZE };
    const win = new BrowserWindow({
      width: size.width,
      height: size.height,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
      webPreferences: { preload: this.options.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: false, spellcheck: false },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    const live: Live = { win, target: input.target, size, timer: setTimeout(() => this.close(live), LIFETIME_MS) };
    const { stack, dropped } = pushToast(this.stack, live);
    this.stack = stack;
    for (const old of dropped) this.close(old, false);
    win.webContents.on('did-fail-load', () => {
      this.log.warn('toast page failed to load, using the native notification');
      this.close(live);
      this.fallback.show(input);
    });
    win.once('ready-to-show', () => {
      this.layout();
      if (!win.isDestroyed()) win.showInactive();
    });
    win.on('closed', () => {
      clearTimeout(live.timer);
      this.stack = this.stack.filter((t) => t !== live);
      this.layout();
    });
    void win.loadURL(this.pageUrl(input, chrome, reducedMotion));
  }

  private close(toast: Live, animate = true): void {
    clearTimeout(toast.timer);
    this.stack = this.stack.filter((t) => t !== toast);
    const { win } = toast;
    if (win.isDestroyed()) return;
    if (animate) {
      win.webContents.executeJavaScript("window.postMessage('leave','*')", true).catch(() => undefined);
      setTimeout(() => !win.isDestroyed() && win.destroy(), 200);
    } else win.destroy();
    this.layout();
  }

  private layout(): void {
    const area = screen.getPrimaryDisplay().workArea;
    const positions = stackToasts(area, this.stack.map((t) => t.size));
    this.stack.forEach((toast, i) => {
      const p = positions[i];
      if (p && !toast.win.isDestroyed()) toast.win.setPosition(p.x, p.y);
    });
  }
}
