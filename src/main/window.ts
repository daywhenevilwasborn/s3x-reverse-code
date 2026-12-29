import { BrowserWindow, nativeImage } from 'electron';
import { BRAND } from '@shared/brand';
import { WINDOW_MIN } from '@shared/contracts/core';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import icon from '../../resources/icon.png?asset';

export const RENDERER_DEV_URL = process.env['ELECTRON_RENDERER_URL'];
export const RENDERER_FILE = join(__dirname, '../renderer/index.html');

/** True for the URL our renderer is served from (dev server or the bundled file). */
export function isAppUrl(url: string): boolean {
  if (RENDERER_DEV_URL) return url.startsWith(RENDERER_DEV_URL);
  return url.split('#')[0]?.split('?')[0] === pathToFileURL(RENDERER_FILE).href;
}

/**
 * `transparent`: the chrome skin draws the window itself as a chrome object (styles/chrome.css), so everything
 * outside its frame must show the desktop; Windows then draws no shadow of its own for it.
 */
export function createMainWindow(options: { show: boolean; transparent?: boolean }): BrowserWindow {
  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: WINDOW_MIN.width,
    minHeight: WINDOW_MIN.height,
    show: false,
    frame: false,
    backgroundColor: options.transparent ? '#00000000' : '#000000',
    transparent: options.transparent === true,
    hasShadow: options.transparent !== true,
    title: BRAND.name,
    icon: nativeImage.createFromPath(icon),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: !!RENDERER_DEV_URL,
    },
  });
  win.removeMenu();
  win.once('ready-to-show', () => {
    if (options.show) win.show();
  });
  loadPage(win);
  return win;
}

/** From the start. `reload` would not do: a page that got stuck on its way has nothing to be loaded again. */
export function loadPage(win: BrowserWindow): void {
  // whoever watches the window is told by «did-fail-load», so the promise has nothing to add
  const loading = RENDERER_DEV_URL ? win.loadURL(RENDERER_DEV_URL) : win.loadFile(RENDERER_FILE);
  loading.catch(() => undefined);
}

/** Whether the interface is on the page. Does not answer while the page is still on its way. */
export async function hasInterface(win: BrowserWindow): Promise<boolean> {
  return (await win.webContents.executeJavaScript("(document.getElementById('root')?.childElementCount ?? 0) > 0")) === true;
}
