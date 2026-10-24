import type { DeskApi } from '@shared/desk-api';
import type { DeskEvent } from '@shared/events';
import type { Envelope } from '@shared/ipc';

/**
 * Dev-only `window.desk` for `npm run preview:web` (injected by scripts/preview.mjs, never part of
 * the Electron build). Forwards calls to the preview backend over HTTP and relays its events.
 */
const listeners = new Set<(event: DeskEvent) => void>();
const events = new EventSource('/__desk/events');
events.onmessage = (message: MessageEvent<string>) => {
  const event = JSON.parse(message.data) as DeskEvent;
  for (const listener of listeners) listener(event);
};

const bridge: DeskApi = {
  invoke: async (channel: string, input?: unknown): Promise<Envelope<unknown>> => {
    const response = await fetch('/__desk/invoke', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel, input }),
    });
    return (await response.json()) as Envelope<unknown>;
  },
  onEvent: (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  platform: 'web',
};

window.desk = bridge;
