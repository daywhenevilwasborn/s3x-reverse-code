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

interface NavState {
  screen: string;
  params: NavParams;
  go: (screen: string, params?: NavParams) => void;
}

let counter = 0;

export const useNav = create<NavState>((set) => ({
  screen: 'dashboard',
  params: {},
  go: (screen, params = {}) => set({ screen, params: { ...params, nonce: ++counter } }),
}));
