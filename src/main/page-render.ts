import { BrowserWindow, session } from 'electron';
import { isHttpUrl } from '@shared/text';
import type { RenderedPage } from './core/context';
import type { Logger } from './core/logger';

const LOAD_TIMEOUT_MS = 30_000;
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

/** Runs in the page at a phone width. */
const MOBILE = `(async () => {
  await new Promise((r) => setTimeout(r, 600));
  const small = Array.from(document.querySelectorAll('button, input:not([type=hidden]), select, [role=button]')).filter((el) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && (r.width < 24 || r.height < 24);
  }).length;
  return JSON.stringify({ overflowX: document.documentElement.scrollWidth > window.innerWidth + 2, smallTargets: small });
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
    let mobile = { overflowX: false, smallTargets: 0 };
    try {
      win.webContents.enableDeviceEmulation({ screenPosition: 'mobile', screenSize: { width: 390, height: 844 }, viewPosition: { x: 0, y: 0 }, viewSize: { width: 390, height: 844 }, deviceScaleFactor: 2, scale: 1 });
      win.setContentSize(390, 844);
      win.webContents.reloadIgnoringCache();
      await sleep(SETTLE_MS);
      mobile = JSON.parse((await win.webContents.executeJavaScript(MOBILE)) as string) as typeof mobile;
    } catch (error) {
      log.warn('quality: phone-width check failed', error);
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
