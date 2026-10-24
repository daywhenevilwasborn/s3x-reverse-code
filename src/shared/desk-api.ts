import type { DeskEvent } from './events';
import type { Envelope } from './ipc';

/** The whole surface exposed to the renderer as `window.desk` (see src/preload/index.ts). */
export interface DeskApi {
  /** Calls `<namespace>.<method>` in the main process. Input is validated there with zod. */
  invoke(channel: string, input?: unknown): Promise<Envelope<unknown>>;
  /** Subscribes to main-process events; returns an unsubscribe function. */
  onEvent(listener: (event: DeskEvent) => void): () => void;
  readonly platform: string;
}
