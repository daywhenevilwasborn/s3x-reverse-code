import { BrowserWindow, session } from 'electron';
import { isHttpUrl } from '@shared/text';
import type { MobileCheck, RenderedPage } from './core/context';
import type { Logger } from './core/logger';

const LOAD_TIMEOUT_MS = 30_000;
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';
const SETTLE_MS = 3_500;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Runs in the page: scrolls down (so lazy content loads), then reads the measurements. */
const MEASURE = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const full = Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement.scrollHeight);
  for (let y = 0; y < full && y < 20000; y += 700) { window.scrollTo(0, y); await wait(60); }
  window.scrollTo(0, 0);
  await wait(300);
  let lcp = null, cls = 0;
  await new Promise((resolve) => {
    try {
      new PerformanceObserver((list) => { for (const e of list.getEntries()) lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    } catch (e) {}
    setTimeout(resolve, 400);
  });
  const imgs = Array.from(document.images);
  const resources = performance.getEntriesByType('resource');
  const bytes = resources.reduce((n, r) => n + (r.transferSize || r.encodedBodySize || 0), 0);
  return JSON.stringify({
    html: '<!doctype html>' + document.documentElement.outerHTML,
    lcp, cls,
    domNodes: document.getElementsByTagName('*').length,
    images: {
      total: imgs.length,
      broken: imgs.filter((i) => i.complete && i.naturalWidth === 0 && (i.currentSrc || i.src)).length,
      oversized: imgs.filter((i) => i.naturalWidth > 1200 && i.clientWidth > 0 && i.naturalWidth > i.clientWidth * 2.5).length,
    },
    transferBytes: bytes,
    requestCount: resources.length + 1,
  });
})()`;

/** Runs in the page as a phone: what a visitor with an iPhone would run into. */
const MOBILE = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let longMs = 0;
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) longMs += e.duration - 50; }).observe({ type: 'longtask', buffered: true }); } catch (e) {}
  await wait(600);
  const vw = window.innerWidth, vh = window.innerHeight, dpr = window.devicePixelRatio || 1;
  const shown = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05; };
  const small = Array.from(document.querySelectorAll('button, input:not([type=hidden]), select, [role=button]')).filter((el) => {
    const r = el.getBoundingClientRect();
    return shown(el) && (r.width < 24 || r.height < 24);
  }).length;
  // photos: wrong shape, too few pixels
  let stretched = 0, stretchedEx = '', lowRes = 0, lowResEx = '';
  for (const img of Array.from(document.images)) {
    if (!img.complete || !img.naturalWidth || !shown(img)) continue;
    const w = img.clientWidth, h = img.clientHeight;
    if (w < 60 || h < 60) continue;
    const st = getComputedStyle(img);
    const src = (img.currentSrc || img.src || '').split('/').pop().slice(0, 60);
    if (/svg/.test(src)) continue;
    const natural = img.naturalWidth / img.naturalHeight, drawn = w / h;
    if (st.objectFit === 'fill' && Math.abs(drawn / natural - 1) > 0.08) { stretched++; if (!stretchedEx) stretchedEx = src; }
    // how many real image pixels land on one CSS pixel of the drawn box
    const scale = st.objectFit === 'cover' ? Math.max(w / img.naturalWidth, h / img.naturalHeight) : Math.min(w / img.naturalWidth, h / img.naturalHeight);
    const pxPerCss = 1 / Math.max(scale, 1e-6);
    if (w >= 160 && pxPerCss < Math.min(dpr, 2) * 0.6) { lowRes++; if (!lowResEx) lowResEx = src + ' (' + img.naturalWidth + ' px на ' + w + ' px экрана)'; }
  }
  // text below 12 px that someone is meant to read
  let tiny = 0, seen = 0;
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() && seen < 4000) {
    const t = walker.currentNode; const el = t.parentElement;
    if (!el || !t.textContent || t.textContent.trim().length < 3) continue;
    seen++;
    if (parseFloat(getComputedStyle(el).fontSize) < 12 && shown(el)) tiny++;
  }
  // full-screen fixed layers the phone has to recompose while scrolling
  let heavy = 0, heavyEx = '';
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    const st = getComputedStyle(el);
    if (st.position !== 'fixed' || !shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width * r.height < vw * vh * 0.5) continue;
    const tag = el.tagName.toLowerCase();
    const costly = tag === 'canvas' || tag === 'video' || st.mixBlendMode !== 'normal' || (st.backdropFilter && st.backdropFilter !== 'none') || (st.filter && st.filter !== 'none') || el.querySelector('canvas, video');
    if (costly) { heavy++; if (!heavyEx) heavyEx = tag + (typeof el.className === 'string' && el.className ? '.' + el.className.split(' ')[0] : ''); }
  }
  // scroll the page the way a thumb does and time every frame
  const frames = [];
  const full = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
  const end = Math.min(full - vh, 9000);
  if (end > 200) {
    window.scrollTo(0, 0);
    await wait(200);
    await new Promise((done) => {
      setTimeout(done, 12000); // frames that never come must not hold the check
      let y = 0, last = performance.now();
      const step = (now) => {
        frames.push(now - last); last = now;
        y += 28; window.scrollTo(0, y);
        if (y < end && frames.length < 400) requestAnimationFrame(step); else done();
      };
      requestAnimationFrame(step);
    });
    window.scrollTo(0, 0);
  }
  frames.shift();
  const slow = frames.filter((f) => f > 50).length;
  return JSON.stringify({
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
    smallTargets: small,
    stretched: { count: stretched, example: stretchedEx },
    lowRes: { count: lowRes, example: lowResEx },
    smallText: tiny,
    scroll: { frames: frames.length, slow, worstMs: Math.round(frames.reduce((m, f) => Math.max(m, f), 0)) },
    longTasksMs: Math.round(longMs),
    heavyFixed: { count: heavy, example: heavyEx },
  });
})()`;

/**
 * Opens a page in a hidden window with its own throw-away session (no cookies, no permissions, no pop-ups)
 * and reports what a visitor's browser would see.
 */
export async function renderPage(url: string, log: Logger): Promise<RenderedPage> {
  if (!isHttpUrl(url)) throw new Error('only http(s) pages can be opened');
  const ses = session.fromPartition(`s3x-quality-${Date.now()}`);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  const win = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    focusable: false,
    width: 1366,
    height: 900,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, webSecurity: true },
  });
  const failed: { url: string; status: number }[] = [];
  const consoleErrors: string[] = [];
  ses.webRequest.onCompleted((details) => {
    if (details.statusCode >= 400) failed.push({ url: details.url, status: details.statusCode });
  });
  // no answer at all counts only for the site's own files: third-party hosts (fonts, analytics) often refuse a hidden window though they serve real visitors
  const siteOrigin = new URL(url).origin;
  ses.webRequest.onErrorOccurred((details) => {
    if (details.error === 'net::ERR_ABORTED') return;
    let own = false;
    try {
      own = new URL(details.url).origin === siteOrigin;
    } catch {
      own = false;
    }
    if (own) failed.push({ url: `${details.url} [${details.error}]`, status: 0 });
  });
  win.webContents.on('console-message', (event) => {
    const e = event as unknown as { level?: string | number; message?: string };
    if (e.level === 'error' || e.level === 3) consoleErrors.push(String(e.message ?? '').slice(0, 200));
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  ses.on('will-download', (event) => event.preventDefault());
  try {
    await Promise.race([win.loadURL(url), sleep(LOAD_TIMEOUT_MS).then(() => Promise.reject(new Error('страница не загрузилась за 30 секунд')))]);
    await sleep(SETTLE_MS);
    const measured = JSON.parse((await win.webContents.executeJavaScript(MEASURE)) as string) as {
      html: string;
      lcp: number | null;
      cls: number;
      domNodes: number;
      images: { total: number; broken: number; oversized: number };
      transferBytes: number;
      requestCount: number;
    };
    const finalUrl = win.webContents.getURL();
    // what failed during the first load only: the reload at a phone width cancels requests on purpose
    const failedFirst = [...failed];

    // the same page at a phone width
    let mobile: MobileCheck = { overflowX: false, smallTargets: 0 };
    try {
      // an iPhone 12: its screen, its pixel density, touch instead of a mouse, its browser name. Sites switch their
      // phone behaviour on (pointer: coarse) or on the user agent, so a narrow desktop window is not enough.
      const dbg = win.webContents.debugger;
      dbg.attach('1.3');
      await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
      await dbg.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await dbg.sendCommand('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
      await dbg.sendCommand('Network.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone' });
      win.setContentSize(390, 844);
      win.webContents.reloadIgnoringCache();
      await sleep(SETTLE_MS + 1500);
      // a hidden window draws no frames, and the scroll test counts frames: the phone window is shown far off-screen,
      // fully transparent and outside the taskbar, so it really paints like a phone would
      win.setOpacity(0);
      win.setPosition(-30000, -30000);
      win.showInactive();
      const answer = await Promise.race([
        win.webContents.executeJavaScript(MOBILE) as Promise<string>,
        sleep(25_000).then(() => Promise.reject(new Error('phone check took over 25 s'))),
      ]);
      mobile = JSON.parse(answer) as MobileCheck;
      try {
        dbg.detach();
      } catch {
        // already gone with the window
      }
    } catch (error) {
      log.warn('quality: phone check failed', error);
    }
    const unique = new Map(failedFirst.map((f) => [f.url, f]));
    return {
      html: measured.html,
      finalUrl,
      consoleErrors: [...new Set(consoleErrors)].slice(0, 20),
      failedRequests: [...unique.values()].slice(0, 30),
      requestCount: measured.requestCount,
      transferBytes: measured.transferBytes,
      lcpMs: measured.lcp === null ? null : Math.round(measured.lcp),
      cls: Math.round(measured.cls * 1000) / 1000,
      domNodes: measured.domNodes,
      images: measured.images,
      mobile,
    };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
