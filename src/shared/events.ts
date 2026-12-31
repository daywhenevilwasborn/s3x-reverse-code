import type { NavTarget } from './types';

/** A page shown inside the window. `failed` says why there is nothing to see («HTTP 404»); '' = it is there. */
export interface PageState {
  open: boolean;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  failed: string;
  /** of a camera's site only its picture is shown, a moving one or a still; `aside` = it was found, but the whole page is shown */
  picture: 'none' | 'video' | 'still' | 'aside';
}
/** `whole` and `picture`: all of a camera's site, or its picture alone */
export type PageAction = 'back' | 'forward' | 'reload' | 'close' | 'whole' | 'picture';
export const NO_PAGE: PageState = { open: false, url: '', title: '', loading: false, canBack: false, canForward: false, failed: '', picture: 'none' };

/** Events pushed from the main process to the renderer over the single `desk:event` channel. */
export type DeskEvent =
  | { type: 'data:changed'; namespace: string }
  | { type: 'actions:changed'; pending: number }
  | { type: 'signals:received'; count: number }
  /** A real thing happened (a signal, a reply, a due follow-up, an executed action): the Summary sends a pulse. */
  | { type: 'activity:added'; module: string; kind: string; refId: number | null; params: Record<string, string | number | boolean | null> }
  | { type: 'nav:goto'; target: NavTarget }
  | { type: 'window:state'; maximized: boolean }
  | { type: 'theme:changed' }
  | { type: 'app:notice'; tone: 'default' | 'ok' | 'warn'; text: string }
  /** the global talk key was pressed while the presence floats over the screen */
  | { type: 'presence:talk' }
  /** a message between the main window and the floating presence (relayed by the main process) */
  | { type: 'presence:msg'; msg: Record<string, unknown> }
  /** the browser inside REVERSE changed page, title or loading */
  | { type: 'browser:state'; state: PageState }
  /** … and the page of a webcam's owner on the map's card */
  | { type: 'osint:site'; state: PageState };

export { DESK_EVENT_CHANNEL, DESK_INVOKE_CHANNEL } from './wire';
