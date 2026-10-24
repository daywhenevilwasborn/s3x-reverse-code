import { create } from 'zustand';

type DockTab = 'chat' | 'proposals' | 'journal';

interface DockState {
  open: boolean;
  tab: DockTab;
  /** something new waits (a proposal or something the Eye did) while the dock is collapsed */
  unread: boolean;
  conversation: string;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  setTab: (tab: DockTab) => void;
  markUnread: () => void;
  newConversation: () => void;
}

const KEY = 's3x.dock.conversation';

const fresh = (): string => {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `d-${Date.now().toString(36)}-${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
};

function initialConversation(): string {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && /^[a-z0-9-]{4,64}$/.test(saved)) return saved;
  } catch {
    // storage may be unavailable: a fresh conversation is fine
  }
  const id = fresh();
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // ignore
  }
  return id;
}

export const useDock = create<DockState>((set, get) => ({
  open: false,
  tab: 'chat',
  unread: false,
  conversation: initialConversation(),
  setOpen: (open) => set({ open, ...(open ? { unread: false } : {}) }),
  toggle: () => get().setOpen(!get().open),
  setTab: (tab) => set({ tab }),
  markUnread: () => {
    if (!get().open) set({ unread: true });
  },
  newConversation: () => {
    const id = fresh();
    try {
      localStorage.setItem(KEY, id);
    } catch {
      // ignore
    }
    set({ conversation: id, tab: 'chat' });
  },
}));
