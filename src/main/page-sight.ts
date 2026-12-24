import { type BrowserWindow, nativeImage } from 'electron';
import { isHttpUrl } from '@shared/text';
import type { PageSight, PhotoAsk, SiteLook, SiteSight } from './core/context';
import { IPHONE_UA, sleep } from './page-render';
import { strangerWindow, type StrangerWindow } from './stranger-window';

/**
 * What a visitor really gets at an address: the page opened in a hidden window as a computer and as an iPhone. The site
 * check reads the page's code; every fault it suspects is proved here, on the screen, before anybody writes about it.
 */

const LOAD_MS = 30_000;
const SETTLE_MS = 3_000;
/** hidden windows at a time: the screening looks at leads in fours, and each window is a whole page with its scripts */
const WINDOWS = 2;
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true } as const;

let busy = 0;
const queue: (() => void)[] = [];

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (busy < WINDOWS) busy += 1;
  else await new Promise<void>((go) => queue.push(go));
  try {
    return await work();
  } finally {
    const next = queue.shift();
    if (next) next();
    else busy -= 1;
  }
}

/** Runs in the page: scrolls through it (lazy content), then reads only what is switched on. Opacity is ignored: it fades in. */
const SIGHT = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const height = () => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
  for (let y = 0; y < height() && y < 24000; y += 600) { window.scrollTo(0, y); await wait(70); }
  await wait(600);
  const on = (el) => el.checkVisibility({ visibilityProperty: true });
  const sized = (el, w, h) => { const r = el.getBoundingClientRect(); return r.width >= w && r.height >= h; };
  // shown now, or in a drop-down whose menu item is shown
  const reachable = (el) => {
    if (on(el)) return true;
    let root = el;
    while (root.parentElement && !on(root.parentElement)) root = root.parentElement;
    const host = root.parentElement;
    if (!host) return false;
    const item = host.closest('li, [aria-haspopup], details');
    if (item && on(item) && sized(item, 1, 1)) return true;
    // Squarespace keeps the button that opens the folder beside it, not around it
    return [...host.children].some((x) => x !== root && x.matches('[aria-haspopup], [aria-expanded]') && on(x) && sized(x, 1, 1));
  };
  const labelOf = (el) => (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || el.title || (el.querySelector('img') || {}).alt || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
  const site = (host) => host.replace(/^www\\./i, '').toLowerCase();
  // a picture that is missing leaves something to see: a box big enough to notice, the torn icon with its words
  // (Chromium shrinks a picture with a description to that), or a block that holds nothing else. A badge that leads to
  // another site is not the owner's picture, a small icon or a strip is missed by nobody
  const gap = (img) => {
    const link = img.closest('a[href]');
    if (link && /^https?:/.test(link.href) && site(new URL(link.href).hostname) !== site(location.hostname)) return false;
    if (sized(img, 60, 60) || (img.alt.trim() && sized(img, 16, 10))) return true;
    let box = img.parentElement;
    for (let i = 0; box && i < 4; i++, box = box.parentElement) {
      if (box.innerText.trim() || [...box.querySelectorAll('img, video, svg, iframe')].some((x) => x !== img && sized(x, 8, 8))) return false;
      if (sized(box, 60, 60)) return true;
    }
    return false;
  };
  // how tall most of the letters look on this very screen: a page laid out wide is shrunk to fit, but one made of big type
  // still reads well (a grooming salon's page 640 wide with type to match was called «a shrunken desktop version»)
  const letters = () => {
    const by = new Map();
    let all = 0;
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode() && all < 20000) {
      const n = walk.currentNode.data.trim().length;
      const el = walk.currentNode.parentElement;
      if (!n || !el || !on(el)) continue;
      const px = parseFloat(getComputedStyle(el).fontSize) || 0;
      by.set(px, (by.get(px) || 0) + n);
      all += n;
    }
    let seen = 0;
    for (const [px, n] of [...by].sort((a, b) => a[0] - b[0])) if ((seen += n) * 2 >= all) return px * Math.min(1, screen.width / document.documentElement.clientWidth);
    return 0;
  };
  const name = (src) => { try { return decodeURIComponent(new URL(src).pathname.split('/').filter(Boolean).pop() || ''); } catch (e) { return ''; } };
  const meta = (n) => { const m = document.querySelector('meta[name="' + n + '" i]'); return m ? m.getAttribute('content') || '' : ''; };
  const jq = window.jQuery && window.jQuery.fn && window.jQuery.fn.jquery;
  const tip = (window.bootstrap && window.bootstrap.Tooltip) || (window.jQuery && window.jQuery.fn && window.jQuery.fn.tooltip && window.jQuery.fn.tooltip.Constructor);
  return JSON.stringify({
    title: document.title || '',
    about: meta('description'),
    text: document.body ? document.body.innerText.slice(0, 200000) : '',
    html: ('<!doctype html>' + document.documentElement.outerHTML).slice(0, 3000000),
    width: document.documentElement.clientWidth,
    letters: document.body ? Math.round(letters() * 10) / 10 : 0,
    links: Array.from(document.querySelectorAll('a, button, [onclick], [role=button], input[type=submit], input[type=button]')).filter(reachable).slice(0, 400).map((el) => ({ label: labelOf(el), url: typeof el.href === 'string' ? el.href : '' })),
    frames: Array.from(document.querySelectorAll('iframe')).filter((f) => f.src && on(f)).map((f) => f.src).slice(0, 40),
    brokenImages: Array.from(document.images).filter((i) => i.complete && i.naturalWidth === 0 && i.src && on(i) && gap(i)).map((i) => name(i.currentSrc || i.src)).filter(Boolean),
    phoneOff: /telephone\\s*=\\s*no/i.test(meta('format-detection')),
    jquery: typeof jq === 'string' ? jq.split(' ')[0] : null,
    bootstrap: tip && typeof tip.VERSION === 'string' ? tip.VERSION : null,
  });
})()`;

/**
 * Runs in the page: finds the words or the missing picture on the screen, brings them to the middle and draws a frame
 * around them. Answers whether the fault is really there to be seen: a picture that did load, words under something else
 * or a blank page make no proof, and whoever decides on the letter would trust them.
 */
const frameOf = (ask: PhotoAsk): string => `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // a page with smooth scrolling is still on its way from the look through it: the frame landed below the words
  document.documentElement.style.setProperty('scroll-behavior', 'auto', 'important');
  if (document.body) document.body.style.setProperty('scroll-behavior', 'auto', 'important');
  const flat = (t) => (t || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const on = (el) => el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true });
  const words = flat(${JSON.stringify(ask.text ?? '')});
  const image = ${JSON.stringify(ask.image ?? '')};
  let el = null;
  if (words) {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (!el && walk.nextNode()) if (flat(walk.currentNode.data).includes(words) && on(walk.currentNode.parentElement)) el = walk.currentNode.parentElement;
    // the words may stand in several elements: the smallest one that holds them all
    if (!el) for (const x of document.body.querySelectorAll('*')) if (on(x) && flat(x.innerText).includes(words)) el = x;
  } else if (image) {
    el = Array.from(document.images).find((i) => on(i) && i.complete && i.naturalWidth === 0 && decodeURIComponent((i.currentSrc || i.src).split(/[?#]/)[0].split('/').pop() || '').startsWith(image)) || null;
    // a missing picture without a size of its own: what a visitor sees is the empty block around it
    for (let i = 0; el && i < 4 && el.parentElement && el.getBoundingClientRect().height < 10; i++) el = el.parentElement;
  }
  const go = () => (el ? el.scrollIntoView({ block: 'center', behavior: 'instant' }) : window.scrollTo({ top: 0, behavior: 'instant' }));
  go();
  await wait(700);
  go();
  await wait(100);
  // the whole screen was asked for: anything but a blank page will do
  if (!el) return !words && !image && (document.body.innerText.trim().length > 0 || Array.from(document.images).some((i) => i.naturalWidth > 0 && on(i)));
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + Math.min(r.height, window.innerHeight) / 2;
  const top = document.elementFromPoint(x, y);
  if (!top || !(el.contains(top) || top.contains(el))) return false;
  const f = document.createElement('div');
  Object.assign(f.style, { position: 'fixed', left: r.left - 8 + 'px', top: r.top - 8 + 'px', width: Math.max(r.width, 24) + 16 + 'px', height: Math.max(r.height, 24) + 16 + 'px', border: '4px solid #e0455a', borderRadius: '6px', boxSizing: 'border-box', zIndex: '2147483647', pointerEvents: 'none' });
  document.documentElement.appendChild(f);
  return true;
})()`;

type Seen = Omit<PageSight, 'error' | 'asked' | 'url' | 'status'>;
const NOTHING: Seen = { title: '', about: '', text: '', html: '', width: 0, letters: 0, links: [], frames: [], brokenImages: [], phoneOff: false, jquery: null, bootstrap: null };

/** The name of the browser's error; «(-3) loading …» is the one that comes without a name: the page moved on by itself. */
const errorOf = (e: unknown): string => {
  const text = String(e instanceof Error ? e.message : e);
  return /\b(ERR_[A-Z_]+)/.exec(text)?.[1] ?? (/\(-3\)/.test(text) ? 'ERR_ABORTED' : text.slice(0, 80));
};

/** One site looked at in the hidden window for strangers' pages. */
class HiddenPage {
  private status = 0;
  private ready = false;
  /** how many times the window went to another page: a site that forwards itself is read where it ends */
  private moves = 0;

  static async create(url: string, forPicture = false): Promise<HiddenPage> {
    return new HiddenPage(await strangerWindow(url, forPicture));
  }

  private readonly win: BrowserWindow;
  private readonly language: string;

  private constructor(window: StrangerWindow) {
    this.win = window.win;
    this.language = window.language;
    const wc = this.win.webContents;
    wc.on('did-navigate', (_event, _url, code) => {
      this.status = code;
      this.ready = false;
      this.moves += 1;
    });
    wc.on('dom-ready', () => {
      this.ready = true;
    });
  }

  /** Opens an address the way a visitor's browser does. The browser's own error, or null when the page opened. */
  async open(url: string): Promise<string | null> {
    if (!isHttpUrl(url)) throw new Error('only http(s) pages can be opened');
    this.status = 0;
    this.ready = false;
    const late = Symbol('late');
    try {
      const done = await Promise.race([this.win.loadURL(url).then(() => null), sleep(LOAD_MS).then(() => late)]);
      // a page that never finishes (a chat, a counter) but is drawn is an open page
      if (done === late && !this.ready) return 'ERR_TIMED_OUT';
      return null;
    } catch (e) {
      const why = errorOf(e);
      // the page moved on by script while it loaded: the next page is the one a visitor gets
      if (why === 'ERR_ABORTED') {
        for (let i = 0; i < 20 && !this.ready; i++) await sleep(500);
        return this.ready ? null : why;
      }
      return why;
    }
  }

  async beAPhone(): Promise<void> {
    const dbg = this.win.webContents.debugger;
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', PHONE);
    await dbg.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await dbg.sendCommand('Network.setUserAgentOverride', { userAgent: IPHONE_UA, acceptLanguage: this.language, platform: 'iPhone' });
  }

  /** Waits until the page stands still: one that forwards itself by script gets the same time again where it lands. */
  private async settle(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      const before = this.moves;
      await sleep(SETTLE_MS);
      if (this.moves === before && this.ready) return;
    }
  }

  async see(url: string): Promise<PageSight> {
    const error = await this.open(url);
    if (error) return { error, asked: url, url, status: this.status, ...NOTHING };
    await this.settle();
    const seen = JSON.parse(await Promise.race([this.win.webContents.executeJavaScript(SIGHT) as Promise<string>, sleep(LOAD_MS).then(() => Promise.reject(new Error('страница не ответила за 30 секунд')))])) as Seen;
    return { error: null, asked: url, url: this.win.webContents.getURL(), status: this.status, ...seen };
  }

  /** The screen as it stands now, with a frame around what was asked for, small enough to keep by the hundred; null = it is not there to be seen. */
  async photo(ask: PhotoAsk): Promise<Buffer | null> {
    const wc = this.win.webContents;
    if (!(await wc.executeJavaScript(frameOf(ask)))) return null;
    await sleep(500);
    const shot = (await Promise.race([wc.debugger.sendCommand('Page.captureScreenshot', { format: 'jpeg', quality: 85 }), sleep(LOAD_MS).then(() => Promise.reject(new Error('снимок страницы не получился')))])) as { data: string };
    const image = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'));
    return image.resize({ width: ask.screen === 'phone' ? 390 : 960, quality: 'good' }).toJPEG(76);
  }

  get address(): string {
    return this.win.webContents.getURL();
  }

  close(): void {
    if (!this.win.isDestroyed()) this.win.destroy();
  }
}

/** Opens an address and says only whether it opened: the browser's error (a bad certificate, no such host…) and where it led. */
export function opensPage(url: string): Promise<{ error: string | null; url: string }> {
  return inTurn(async () => {
    const page = await HiddenPage.create(url);
    try {
      const error = await page.open(url);
      return { error, url: error ? url : page.address };
    } finally {
      page.close();
    }
  });
}

/** The site as a visitor meets it: its first page on a computer and on a phone, and the inner pages asked for. */
export function lookAtSite(url: string, look: SiteLook = {}): Promise<SiteSight> {
  return inTurn(async () => {
    const page = await HiddenPage.create(url);
    try {
      const computer = await page.see(url);
      const inner: PageSight[] = [];
      if (!computer.error) {
        for (const u of look.inner?.(computer) ?? []) inner.push(await page.see(u).catch((e: unknown) => ({ error: errorOf(e), asked: u, url: u, status: 0, ...NOTHING })));
        await page.beAPhone();
      }
      const phone = computer.error ? computer : await page.see(url);
      return { computer, phone, inner };
    } finally {
      page.close();
    }
  });
}

/**
 * A picture of the page as a visitor sees it; null when what was asked for is not on the screen. Throws when the page
 * does not open: a browser's error page proves nothing.
 */
export function photograph(url: string, ask: PhotoAsk): Promise<Buffer | null> {
  return inTurn(async () => {
    const page = await HiddenPage.create(url, true);
    try {
      if (ask.screen === 'phone') await page.beAPhone();
      const sight = await page.see(url);
      // a page that answers «not found» with its own page is exactly what is photographed
      if (sight.error && sight.error !== 'ERR_HTTP_RESPONSE_CODE_FAILURE') throw new Error(sight.error);
      return await page.photo(ask);
    } finally {
      page.close();
    }
  });
}
