import { create } from 'zustand';

/** Screen parameters: record to open, tab, or a one-shot action ("create", "next"). */
export interface NavParams {
  id?: number;
  /** a vault note (Memory graph) */
  path?: string;
  tab?: string;
  action?: string;
  /** changes on every navigation so screens can react to repeated requests */
  nonce?: number;
}

/** Where REVERSE opens and where the brand mark in the top left takes you back to. */
export const HOME_SCREEN = 'agents';
const HISTORY_MAX = 50;

interface NavState {
  screen: string;
  params: NavParams;
  /** the screens visited before this one, newest last (a back step returns to the last) */
  history: { screen: string; params: NavParams }[];
  go: (screen: string, params?: NavParams) => void;
  back: () => void;
  home: () => void;
}

let counter = 0;

export const useNav = create<NavState>((set, get) => ({
  screen: HOME_SCREEN,
  params: {},
  history: [],
  go: (screen, params = {}) => {
    const { screen: from, params: was, history } = get();
    // a repeated request on the same screen (a new tab, the next record) is not a step to go back to
    const next = screen === from ? history : [...history, { screen: from, params: was }].slice(-HISTORY_MAX);
    set({ screen, params: { ...params, nonce: ++counter }, history: next });
  },
  back: () => {
    const { history } = get();
    const prev = history[history.length - 1];
    if (!prev) return;
    set({ screen: prev.screen, params: { ...prev.params, nonce: ++counter }, history: history.slice(0, -1) });
  },
  home: () => get().go(HOME_SCREEN),
}));
