import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { DeskApi } from '../shared/desk-api';
import type { DeskEvent } from '../shared/events';
import type { Envelope } from '../shared/ipc';
import { CHANNEL_PATTERN, DESK_EVENT_CHANNEL, DESK_INVOKE_CHANNEL } from '../shared/wire';

/**
 * The renderer's only bridge to the main process. Sandboxed (no Node), single file (bundled).
 * Exposes `window.desk.invoke(channel, input)` and `window.desk.onEvent(listener)`; the main process
 * validates the channel and the input with zod on every call.
 */
const api: DeskApi = {
  invoke: (channel: string, input?: unknown): Promise<Envelope<unknown>> => {
    if (typeof channel !== 'string' || !CHANNEL_PATTERN.test(channel)) {
      return Promise.resolve({ ok: false, error: { code: 'UNKNOWN_CHANNEL', message: 'invalid channel' } });
    }
    return ipcRenderer.invoke(DESK_INVOKE_CHANNEL, channel, input) as Promise<Envelope<unknown>>;
  },
  onEvent: (listener: (event: DeskEvent) => void) => {
    const wrapped = (_event: IpcRendererEvent, payload: DeskEvent) => listener(payload);
    ipcRenderer.on(DESK_EVENT_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(DESK_EVENT_CHANNEL, wrapped);
    };
  },
  platform: process.platform,
};

contextBridge.exposeInMainWorld('desk', api);
