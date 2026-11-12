import { BrowserWindow, session, WebContentsView } from 'electron';
import type { DeskEvent } from '@shared/events';
import type { Logger } from './core/logger';

export interface BrowserState {
  open: boolean;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
}

const PARTITION = 'persist:s3x-browser';

/**
 * The browser inside REVERSE (Rose's pages and links): a real Chromium page in a WebContentsView laid over the panel
 * the renderer draws, so she can open a source and Lelouch sees it right there. Its own cookie jar (not the app's),
 * sandboxed, no preload, http(s) only; new windows open in the same view; every permission (camera, notifications…)
 * is refused. The renderer tells where the panel is; nothing here can reach the app's IPC.
 */
export class BrowserPanel {
  private view: WebContentsView | null = null;
  private visible = false;

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly send: (event: DeskEvent) => void,
    private readonly log: Logger,
  ) {
    const s = session.fromPartition(PARTITION);
    s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    s.setPermissionCheckHandler(() => false);
  }

  state(): BrowserState {
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return { open: false, url: '', title: '', loading: false, canBack: false, canForward: false };
    return { open: this.visible, url: wc.getURL(), title: wc.getTitle(), loading: wc.isLoading(), canBack: wc.navigationHistory.canGoBack(), canForward: wc.navigationHistory.canGoForward() };
  }

  open(raw: string): BrowserState {
    const url = safeUrl(raw);
    const view = this.ensure();
    if (!view) return this.state();
    this.visible = true;
    void view.webContents.loadURL(url).catch((error) => this.log.warn('browser: page did not load', error));
    this.push();
    return this.state();
  }

  /** Where the panel is in the window (CSS pixels); null hides the page. */
  bounds(rect: { x: number; y: number; w: number; h: number } | null): void {
    const win = this.getWindow();
    if (!this.view || !win) return;
    if (!rect || !this.visible) {
      this.view.setVisible(false);
      return;
    }
    this.view.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(1, Math.round(rect.w)), height: Math.max(1, Math.round(rect.h)) });
    this.view.setVisible(true);
  }

  nav(action: 'back' | 'forward' | 'reload' | 'close'): BrowserState {
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return this.state();
    if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (action === 'reload') wc.reload();
    else if (action === 'close') {
      this.visible = false;
      this.view?.setVisible(false);
    }
    this.push();
    return this.state();
  }

  private ensure(): WebContentsView | null {
    const win = this.getWindow();
    if (!win) return null;
    if (this.view && !this.view.webContents.isDestroyed()) {
      if (!win.contentView.children.includes(this.view)) win.contentView.addChildView(this.view);
      return this.view;
    }
    const view = new WebContentsView({ webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false } });
    view.setBackgroundColor('#000000');
    view.setVisible(false);
    const wc = view.webContents;
    // a link that wants a new window opens here, in the same panel
    wc.setWindowOpenHandler(({ url }) => {
      try {
        void wc.loadURL(safeUrl(url));
      } catch {
        // not a web address: ignored
      }
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, url) => {
      if (!/^https?:\/\//i.test(url)) e.preventDefault();
    });
    for (const ev of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading'] as const) wc.on(ev as 'did-stop-loading', () => this.push());
    win.contentView.addChildView(view);
    this.view = view;
    return view;
  }

  private push(): void {
    this.send({ type: 'browser:state', state: this.state() });
  }
}

/** http(s) only; a bare «site.com» gets https://; anything else becomes a search. */
export function safeUrl(raw: string): string {
  const s = raw.trim();
  if (/^https?:\/\//i.test(s)) {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('only web pages');
    return u.toString();
  }
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s)) return `https://${s}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(s)}`;
}
