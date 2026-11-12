import { BrowserWindow, globalShortcut, screen } from 'electron';
import { join } from 'node:path';
import { DESK_EVENT_CHANNEL, type DeskEvent } from '@shared/events';
import type { Logger } from './core/logger';
import { RENDERER_DEV_URL, RENDERER_FILE } from './window';

/** The key that wakes her from any program while she floats over the screen. */
export const TALK_SHORTCUT = 'Control+Shift+Space';

const W = 340;
const H = 460;

/**
 * «Поверх всего»: the presence in a small transparent window that stays above every other window (a browser, a game in
 * borderless mode), at the bottom right, draggable by its ring. The same renderer in overlay mode (?view=overlay): the
 * voice, the session and the cards run there while it is on, so she hears and answers with REVERSE minimised.
 * Clicks pass through the empty parts of the window (the renderer says when the mouse is over the orb or a card).
 */
export class PresenceOverlay {
  private win: BrowserWindow | null = null;

  constructor(private readonly log: Logger) {}

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  set(on: boolean): void {
    if (on) this.open();
    else this.close();
  }

  isOn(): boolean {
    return !!this.window;
  }

  /** Over the orb or a card: take the clicks; elsewhere: let them through to the window underneath. */
  mouse(through: boolean): void {
    this.window?.setIgnoreMouseEvents(through, { forward: true });
  }

  send(event: DeskEvent): void {
    this.window?.webContents.send(DESK_EVENT_CHANNEL, event);
  }

  private open(): void {
    if (this.window) {
      this.window.showInactive();
      return;
    }
    const area = screen.getPrimaryDisplay().workArea;
    const win = new BrowserWindow({
      width: W,
      height: H,
      x: area.x + area.width - W - 12,
      y: area.y + area.height - H - 12,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        devTools: !!RENDERER_DEV_URL,
        // it keeps listening and animating while another program has the focus
        backgroundThrottling: false,
      },
    });
    // above full-screen-like windows too (the «screen-saver» level is the highest normal apps may use)
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true);
    win.removeMenu();
    win.setIgnoreMouseEvents(true, { forward: true });
    win.once('ready-to-show', () => win.showInactive());
    win.on('closed', () => {
      if (this.win === win) this.win = null;
      globalShortcut.unregister(TALK_SHORTCUT);
    });
    if (RENDERER_DEV_URL) void win.loadURL(`${RENDERER_DEV_URL}?view=overlay`);
    else void win.loadFile(RENDERER_FILE, { query: { view: 'overlay' } });
    this.win = win;
    try {
      const ok = globalShortcut.register(TALK_SHORTCUT, () => this.send({ type: 'presence:talk' }));
      if (!ok) this.log.warn(`the shortcut ${TALK_SHORTCUT} is taken by another program`);
    } catch (error) {
      this.log.warn('global shortcut failed', error);
    }
  }

  private close(): void {
    const win = this.window;
    this.win = null;
    globalShortcut.unregister(TALK_SHORTCUT);
    if (win) win.destroy();
  }
}
