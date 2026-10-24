import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { DESK_INVOKE_CHANNEL } from '@shared/events';
import type { Envelope } from '@shared/ipc';
import type { Logger } from '../core/logger';
import type { Router } from './router';

/**
 * Connects the router to Electron. One invoke channel carries `(channel, input)`; the router
 * validates both. Calls from any frame other than our own renderer are refused.
 */
export function bridgeIpc(router: Router, isTrustedUrl: (url: string) => boolean, log: Logger): () => void {
  const handler = async (event: IpcMainInvokeEvent, channel: unknown, input: unknown): Promise<Envelope<unknown>> => {
    const url = event.senderFrame?.url ?? '';
    if (!isTrustedUrl(url)) {
      log.warn(`ipc call from untrusted frame refused: ${url}`);
      return { ok: false, error: { code: 'FORBIDDEN', message: 'untrusted sender' } };
    }
    return router.dispatch(channel, input);
  };
  ipcMain.handle(DESK_INVOKE_CHANNEL, handler);
  return () => ipcMain.removeHandler(DESK_INVOKE_CHANNEL);
}
