import { app, BrowserWindow, session } from 'electron';
import { chromeUserAgent } from './browser';
import { markWebPage } from './security';

/** this computer and its home network: a stranger's page has no business there */
const OWN_NETWORK = /^(?:https?|wss?):\/\/(?:localhost\b|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|\[(?:::1|f[cd]|fe80))/i;

/** Runs before the page's own scripts: the two windows of Windows a page can call up without a click. */
const QUIET = `(() => {
  window.print = () => {};
  const no = () => Promise.reject(new DOMException('not allowed', 'NotAllowedError'));
  try { Object.defineProperty(navigator, 'credentials', { value: { get: no, create: no, store: no, preventSilentAccess: () => Promise.resolve() } }); } catch (e) {}
})()`;

let opened = 0;

export interface StrangerWindow {
  win: BrowserWindow;
  /** what the window tells sites it speaks */
  language: string;
  userAgent: string;
}

/**
 * The one hidden window for pages of strangers (a lead's site, a checked address). It looks like an ordinary Chrome to
 * them, and nothing they do reaches the owner: no links to his browser, no «open the app?», no alerts, no print or
 * sign-in windows, no downloads, no permissions, no sound, no access to this computer's own network. Its session is
 * thrown away with it. Every hidden look at a site goes through here, so the rules are written once.
 * `forPicture`: drawn off the screen, so that a screenshot shows the page as it is now (a hidden window keeps its last
 * frame, or never draws one: pictures came out of another place of the page, or the screenshot hung).
 */
export async function strangerWindow(url: string, forPicture = false): Promise<StrangerWindow> {
  // one that speaks its visitors' language: a parking page answered this computer in Russian
  const language = /\.pl(?:[/:?#]|$)/i.test(url) ? 'pl-PL,pl,en' : 'en-US,en';
  // some sites answer «Electron/…» with an error page, and then every fault found is ours
  const userAgent = chromeUserAgent(app.userAgentFallback);
  opened += 1;
  const ses = session.fromPartition(`s3x-stranger-${Date.now()}-${opened}`);
  ses.setUserAgent(userAgent, language);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (event) => event.preventDefault());
  if (!OWN_NETWORK.test(url)) ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: OWN_NETWORK.test(details.url) }));
  const win = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    focusable: false,
    width: 1366,
    height: 900,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, webSecurity: true, disableDialogs: true, offscreen: forPicture },
  });
  const wc = win.webContents;
  markWebPage(wc);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.setAudioMuted(true);
  // a page that asks «leave this page?» does not keep the window
  wc.on('will-prevent-unload', (event) => event.preventDefault());
  try {
    // what is set before the window has any page is lost with its first one
    await win.loadURL('about:blank');
    wc.debugger.attach('1.3');
    await wc.debugger.sendCommand('Page.enable');
    await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: QUIET });
    // the header alone does not change what scripts read
    await wc.debugger.sendCommand('Network.setUserAgentOverride', { userAgent, acceptLanguage: language, platform: 'Win32' });
  } catch (e) {
    win.destroy();
    throw e;
  }
  return { win, language, userAgent };
}
