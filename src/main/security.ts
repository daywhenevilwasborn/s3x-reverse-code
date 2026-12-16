import { app, session, shell, type WebContents } from 'electron';
import { isHttpUrl } from '@shared/text';
import type { Logger } from './core/logger';
import { linkFate } from './link-fate';

/** Opens a link in the default browser only after an http(s) check. */
export async function openExternalSafely(url: string): Promise<void> {
  if (!isHttpUrl(url)) throw new Error('only http(s) links can be opened');
  await shell.openExternal(url);
}

/**
 * Pages of the web we opened on purpose: the browser inside REVERSE (logging in to the brand site threw the owner out to
 * Chrome at the first redirect) and the hidden windows that look at sites. They move inside their own window; whoever
 * opens one marks it the moment it is created.
 */
const webPages = new WeakSet<WebContents>();
export function markWebPage(contents: WebContents): void {
  webPages.add(contents);
}

/** The camera is closed unless the owner switched it on in Settings (app.camera); the microphone is always allowed for the app's own page. */
let cameraAllowed = false;
export function setCameraAllowed(on: boolean): void {
  cameraAllowed = on;
}

/**
 * App-wide hardening: no permissions, no new windows, no navigation away from the app,
 * no <webview>. Links of the app's own screen are routed to the default browser (link-fate.ts).
 */
export function hardenApp(isAppUrl: (url: string) => boolean, log: Logger): void {
  // the microphone, and the camera only while Settings allow it; only for the app's own page
  const micOnly = (permission: string, url: string | undefined, types: readonly string[] | undefined): boolean =>
    permission === 'media' && !!url && isAppUrl(url) && (types ?? []).length > 0 && (types ?? []).every((t) => t === 'audio' || (t === 'video' && cameraAllowed));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const types = (details as { mediaTypes?: string[] }).mediaTypes;
    if (micOnly(permission, (details as { requestingUrl?: string }).requestingUrl, types)) return callback(true);
    log.warn(`permission request denied: ${permission}`);
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    const mediaType = (details as { mediaType?: string }).mediaType;
    return permission === 'media' && isAppUrl(requestingOrigin) && (mediaType === 'audio' || mediaType === 'unknown' || (mediaType === 'video' && cameraAllowed));
  });

  app.on('web-contents-created', (_event, contents: WebContents) => {
    const fateOf = (url: string) => linkFate(webPages.has(contents) ? 'web' : isAppUrl(contents.getURL()) ? 'app' : 'other', url, isAppUrl(url));
    const toChrome = (url: string): void => void openExternalSafely(url).catch((error) => log.warn('openExternal failed', error));
    contents.setWindowOpenHandler(({ url }) => {
      // a web page sets its own handler; the app's screen never opens a window of its own
      if (!webPages.has(contents) && isAppUrl(contents.getURL()) && isHttpUrl(url)) toChrome(url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      const fate = fateOf(url);
      if (fate !== 'stay') event.preventDefault();
      if (fate === 'chrome') toChrome(url);
    });
    // a frame inside a web page or a redirect may ask for another program («tel:», an app store): never
    for (const name of ['will-frame-navigate', 'will-redirect'] as const) {
      contents.on(name as 'will-redirect', (event) => {
        if (webPages.has(contents) && !/^(?:https?|about|data|blob):/i.test(event.url)) event.preventDefault();
      });
    }
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}
