import { app, session, shell, type WebContents } from 'electron';
import { isHttpUrl } from '@shared/text';
import type { Logger } from './core/logger';

/** Opens a link in the default browser only after an http(s) check. */
export async function openExternalSafely(url: string): Promise<void> {
  if (!isHttpUrl(url)) throw new Error('only http(s) links can be opened');
  await shell.openExternal(url);
}

/**
 * App-wide hardening: no permissions, no new windows, no navigation away from the app,
 * no <webview>. External links are routed to the default browser.
 */
export function hardenApp(isAppUrl: (url: string) => boolean, log: Logger): void {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    log.warn(`permission request denied: ${permission}`);
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);

  app.on('web-contents-created', (_event, contents: WebContents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (isHttpUrl(url)) void openExternalSafely(url).catch((error) => log.warn('openExternal failed', error));
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (!isAppUrl(url)) {
        event.preventDefault();
        if (isHttpUrl(url)) void openExternalSafely(url).catch((error) => log.warn('openExternal failed', error));
      }
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}
