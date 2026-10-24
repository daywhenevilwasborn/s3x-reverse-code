import { BrowserWindow, nativeImage } from 'electron';
import { BRAND } from '@shared/brand';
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

export function createMainWindow(options: { show: boolean }): BrowserWindow {
  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    frame: false,
    backgroundColor: '#000000',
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
  if (RENDERER_DEV_URL) void win.loadURL(RENDERER_DEV_URL);
  else void win.loadFile(RENDERER_FILE);
  return win;
}
