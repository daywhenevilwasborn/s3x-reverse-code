import { create } from 'zustand';

export type Tone = 'default' | 'ok' | 'warn';
export type QuickAddKind = 'task' | 'lead' | 'note';

export interface Notice {
  id: number;
  text: string;
  tone: Tone;
}

interface UiState {
  palette: boolean;
  quickAdd: QuickAddKind | null;
  pending: boolean;
  notices: Notice[];
  setPalette: (open: boolean) => void;
  setQuickAdd: (kind: QuickAddKind | null) => void;
  setPending: (open: boolean) => void;
  notify: (text: string, tone?: Tone) => void;
  dismiss: (id: number) => void;
}

let seq = 0;

export const useUi = create<UiState>((set, get) => ({
  palette: false,
  quickAdd: null,
  pending: false,
  notices: [],
  setPalette: (palette) => set({ palette, quickAdd: null }),
  setQuickAdd: (quickAdd) => set({ quickAdd, palette: false }),
  setPending: (pending) => set({ pending }),
  notify: (text, tone = 'default') => {
    const id = ++seq;
    set({ notices: [...get().notices.slice(-3), { id, text, tone }] });
    setTimeout(() => get().dismiss(id), tone === 'warn' ? 7000 : 3500);
  },
  dismiss: (id) => set({ notices: get().notices.filter((n) => n.id !== id) }),
}));

/** Shortcut for components outside React render flow. */
export const notify = (text: string, tone?: Tone): void => useUi.getState().notify(text, tone);
