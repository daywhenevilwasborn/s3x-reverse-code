import { app, session, WebContentsView, type BrowserWindow } from 'electron';
import { NO_PAGE, type DeskEvent, type PageAction, type PageState } from '@shared/events';
import type { Logger } from './core/logger';
import { markWebPage } from './security';
import { OWN_NETWORK } from './web/public-address';

/** Whose page the panel shows. */
export interface PanelKind {
  partition: string;
  event: 'browser:state' | 'osint:site';
  /**
   * A stranger's page looked at for a moment (a webcam's site): only its picture is shown, without sound, permissions,
   * downloads, windows of its own or anything of this computer's network. The page is gone when the panel closes, and
   * what the sites remember is gone with the program.
   */
  guest?: boolean;
}
export const OWN_BROWSER: PanelKind = { partition: 'persist:s3x-browser', event: 'browser:state' };
export const CAMERA_SITE: PanelKind = { partition: 's3x-camera-site', event: 'osint:site', guest: true };

/**
 * Leaves of the page only the camera: its largest moving or still picture is lifted over everything else, a cookie
 * question too, which so stays unanswered. `on: false` gives the whole page back. Answers what kind of picture it is.
 * It runs in a world of its own: the page sees neither the script nor its variables.
 */
const onlyThePicture = (on: boolean): string => `((on) => {
  const old = globalThis.lifted;
  if (old) {
    old.el.removeAttribute('popover');
    old.el.style.cssText = old.style;
    document.documentElement.style.overflow = '';
    globalThis.lifted = null;
  }
  if (!on) return old ? 'aside' : 'none';
  const foreign = /doubleclick|googlesyndication|adservice|[/.]ads?[/.]|consent|cookie|captcha|disqus|facebook\\.com\\/plugins|\\/maps/i;
  const floats = (el) => { for (let e = el; e; e = e.parentElement) if (getComputedStyle(e).position === 'fixed') return true; return false; };
  let best = null, most = 0;
  for (const el of document.querySelectorAll('video, iframe, img, canvas')) {
    const r = el.getBoundingClientRect(), size = r.width * r.height * ({ VIDEO: 6, IFRAME: 3 }[el.tagName] ?? 1);
    if (size <= most || r.width < 160 || r.height < 90 || getComputedStyle(el).visibility === 'hidden' || foreign.test(el.src || '') || floats(el)) continue;
    [best, most] = [el, size];
  }
  if (!best || !best.showPopover) return 'none';
  globalThis.lifted = { el: best, style: best.style.cssText };
  best.popover = 'manual';
  best.style.cssText += ';position:fixed;inset:0;margin:0;padding:0;border:0;width:100vw;height:100vh;max-width:none;max-height:none;min-width:0;min-height:0;transform:none;opacity:1;background:#000;object-fit:contain';
  for (const name of [...best.style]) best.style.setProperty(name, best.style.getPropertyValue(name), 'important');
  best.showPopover();
  document.documentElement.style.overflow = 'hidden';
  // a player that has not begun shows its cover, perhaps of last summer: it is started, and called a still until it runs
  const waits = best.tagName === 'VIDEO' && (best.paused || best.readyState < 2);
  if (waits) best.play().catch(() => undefined);
  return best.tagName === 'IMG' || waits ? 'still' : 'video';
})(${on})`;
/** … when the page stands, and again when its player has come */
const LOOK_MS = [300, 1500, 4000];
/** … and then what is seen is looked at: a player that waits for an answer to the site's question is only black */
const BLANK_MS = 7000;

/** Whether a picture has nothing on it: one even colour. A camera at night is dark, but never even. */
export function blank(bitmap: Uint8Array): boolean {
  const [low, high] = [[255, 255, 255], [0, 0, 0]];
  for (let i = 0; i + 3 < bitmap.length; i += 4 * 7)
    for (let c = 0; c < 3; c++) {
      low[c] = Math.min(low[c]!, bitmap[i + c]!);
      high[c] = Math.max(high[c]!, bitmap[i + c]!);
    }
  return high.every((v, c) => v - low[c]! < 6);
}

/** `town.pl` of `cam.town.pl`; under `co.uk` or `com.pl` a site has one word more */
const siteOf = (url: string): string => /[^.]+\.(?:(?:com?|net|org|gov|edu|ac|or|ne|go)\.[a-z]{2}|[^.]+)$/.exec(new URL(url).hostname)?.[0] ?? '';
/** A page of a stranger may lead on only within its own site: an advertisement's window opens nothing here. */
export function sameSite(from: string, to: string): boolean {
  try {
    return /^https?:$/.test(new URL(to).protocol) && siteOf(from) !== '' && siteOf(from) === siteOf(to);
  } catch {
    return false;
  }
}

/**
 * The browser inside REVERSE (Rose's pages and links): a real Chromium page in a WebContentsView laid over the panel
 * the renderer draws, so she can open a source and the owner sees it right there. Its own cookie jar (not the app's),
 * sandboxed, no preload, http(s) only; new windows open in the same view; every permission (camera, notifications…)
 * is refused. The renderer tells where the panel is; nothing here can reach the app's IPC.
 */
export class BrowserPanel {
  private view: WebContentsView | null = null;
  private visible = false;
  private failed = '';
  /** a guest's page: the owner asked for all of it, and whether its picture was found */
  private whole = false;
  private picture: PageState['picture'] = 'none';

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly send: (event: DeskEvent) => void,
    private readonly log: Logger,
    private readonly kind: PanelKind = OWN_BROWSER,
  ) {
    const s = session.fromPartition(kind.partition);
    // sites see an ordinary Chrome: with «Electron/…» or the app name in the user agent Google, Discord and others refuse to log in
    s.setUserAgent(chromeUserAgent(app.userAgentFallback));
    // only what a normal page needs to work; camera, microphone, location, notifications stay refused
    const allowed = new Set(kind.guest ? [] : ['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
    s.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)));
    s.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
    if (kind.guest) {
      s.on('will-download', (event) => event.preventDefault());
      s.webRequest.onBeforeRequest((details, callback) => callback({ cancel: OWN_NETWORK.test(details.url) }));
    }
  }

  state(): PageState {
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return NO_PAGE;
    return { open: this.visible, url: wc.getURL(), title: wc.getTitle(), loading: wc.isLoading(), canBack: wc.navigationHistory.canGoBack(), canForward: wc.navigationHistory.canGoForward(), failed: this.failed, picture: this.picture };
  }

  /** `referrer`: an embedded player wants to know that a program shows it, or it does not play. */
  open(raw: string, referrer?: string): PageState {
    const url = safeUrl(raw);
    if (this.kind.guest) this.forget();
    const view = this.ensure();
    if (!view) return this.state();
    this.visible = true;
    this.failed = '';
    this.whole = false;
    // a page that goes on to another one by itself ends the first loading: that is no fault
    void view.webContents.loadURL(url, referrer ? { httpReferrer: referrer } : {}).catch((error) => !this.kind.guest && this.log.warn('browser: page did not load', error));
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

  /** The page ends with its process: a player left behind would go on loading the network and the processor. */
  private forget(): void {
    const view = this.view;
    this.view = null;
    this.visible = false;
    this.picture = 'none';
    if (!view) return;
    this.getWindow()?.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  nav(action: PageAction): PageState {
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return this.state();
    if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (action === 'reload') wc.reload();
    else if (action === 'whole' || action === 'picture') {
      this.whole = action === 'whole';
      void this.lift(this.view!);
    }
    else if (action === 'close') {
      if (this.kind.guest) this.forget();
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
    const { guest = false, partition } = this.kind;
    const view = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false, ...(guest ? { disableDialogs: true, autoplayPolicy: 'no-user-gesture-required' as const } : {}) } });
    view.setBackgroundColor('#000000');
    view.setVisible(false);
    const wc = view.webContents;
    markWebPage(wc); // before any navigation: the app-wide «send links to Chrome» rule must not touch this page
    // the usual browser keys: F5 / Ctrl+R reload, Alt+← / Alt+→ back and forward
    wc.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return;
      const k = input.key;
      if (k === 'F5' || ((input.control || input.meta) && k.toLowerCase() === 'r')) wc.reload();
      else if (input.alt && k === 'ArrowLeft' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      else if (input.alt && k === 'ArrowRight' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
      else return;
      e.preventDefault();
    });
    if (guest) this.asGuest(view);
    // a link that wants a new window opens here, in the same panel
    wc.setWindowOpenHandler(({ url }) => {
      if (guest && !sameSite(wc.getURL(), url)) return { action: 'deny' };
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

  private asGuest(view: WebContentsView): void {
    const wc = view.webContents;
    view.setBorderRadius(6);
    wc.setAudioMuted(true);
    wc.on('will-prevent-unload', (event) => event.preventDefault());
    const say = (failed: string) => {
      if (this.view !== view) return;
      this.failed = failed;
      this.push();
    };
    wc.on('did-navigate', (_e, _url, code) => say(code >= 400 ? `HTTP ${code}` : ''));
    // -3 = the page itself went on to another address
    wc.on('did-fail-load', (_e, code, word, _url, main) => main && code !== -3 && say(word || String(code)));
    wc.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) this.picture = 'none';
    });
    wc.on('did-finish-load', () => {
      for (const ms of LOOK_MS) setTimeout(() => !this.whole && void this.lift(view), ms);
      setTimeout(() => void this.wholeIfBlank(view), BLANK_MS);
    });
    // a click may have started the player in the place of its still picture
    wc.on('input-event', (_e, input) => {
      if (input.type === 'mouseUp' && this.picture === 'still') setTimeout(() => !this.whole && void this.lift(view), LOOK_MS[1]);
    });
  }

  private async lift(view: WebContentsView): Promise<void> {
    const wc = view.webContents;
    if (this.view !== view || wc.isDestroyed()) return;
    // the page may be gone by the time of its answer
    const found: unknown = await wc.executeJavaScriptInIsolatedWorld(1, [{ code: onlyThePicture(!this.whole) }]).catch(() => 'none');
    if (this.view !== view) return;
    this.picture = found === 'video' || found === 'still' || found === 'aside' ? found : 'none';
    this.push();
  }

  private async wholeIfBlank(view: WebContentsView): Promise<void> {
    if (this.view !== view || this.whole || this.picture === 'none' || !view.getVisible()) return;
    const seen = await view.webContents.capturePage().catch(() => null);
    if (!seen || seen.isEmpty() || !blank(seen.toBitmap()) || this.view !== view) return;
    this.whole = true;
    await this.lift(view);
  }

  private push(): void {
    this.send({ type: this.kind.event, state: this.state() });
  }
}

/** The app's user agent without the «S3X REVERSE/x» and «Electron/x» parts: what plain Chrome sends. */
export function chromeUserAgent(ua: string): string {
  // the app name («S3X REVERSE/0.1.0», with a space) sits between «(KHTML, like Gecko)» and «Chrome/»
  return ua
    .replace(/(\(KHTML, like Gecko\)).*?(Chrome\/)/, '$1 $2')
    .replace(/\sElectron\/\S+/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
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
