import { agentsContract } from '@modules/agents/contract';
import type { StageReport } from '../store/stage';
import { api } from './api';
import { onDeskEvent } from './events';

/** This renderer is the floating presence window (?view=overlay), not the main REVERSE window. */
export const IS_OVERLAY = typeof location !== 'undefined' && new URLSearchParams(location.search).get('view') === 'overlay';

/** What the two windows tell each other. */
export type PresenceMsg =
  | { t: 'stage'; report: StageReport | null; tidy?: boolean; history?: boolean }
  | { t: 'nav'; module: string }
  | { t: 'talk' }
  | { t: 'browser'; url: string }
  | { t: 'overlay'; on: boolean };

const agents = api(agentsContract);

/**
 * Sent through the main process, which hands it to both windows: the app is loaded from file://, an opaque origin,
 * so a BroadcastChannel never reached the other window (the floating window's «покажи отчёт» did nothing).
 * The sender also gets its own message back and ignores it by the stamp.
 */
const me = Math.random().toString(36).slice(2);

export function post(msg: PresenceMsg): void {
  void agents.presenceRelay({ msg: { ...msg, from: me } }).catch(() => undefined);
}

export function onPresenceMsg(handler: (msg: PresenceMsg) => void): () => void {
  return onDeskEvent((e) => {
    if (e.type !== 'presence:msg' || e.msg['from'] === me) return;
    handler(e.msg as unknown as PresenceMsg);
  });
}
