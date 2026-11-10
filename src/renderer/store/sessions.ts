import { create } from 'zustand';
import type { SessionId } from '@modules/agents/contract';

/** The session window (Лливель / the Eye in real Claude Code terminals): open or not, and whose. */
interface SessionsState {
  open: boolean;
  active: SessionId;
  show: (id?: SessionId) => void;
  hide: () => void;
  toggle: () => void;
  setActive: (id: SessionId) => void;
}

export const useSessions = create<SessionsState>((set) => ({
  open: false,
  active: 'llivel',
  show: (id) => set((s) => ({ open: true, active: id ?? s.active })),
  hide: () => set({ open: false }),
  toggle: () => set((s) => ({ open: !s.open })),
  setActive: (id) => set({ active: id }),
}));

/** Colour level of a percentage: context gets expensive from 60 %, a limit is tight from 80 %. */
export function level(pct: number | null | undefined, warn: number, danger: number): 'ok' | 'warn' | 'danger' | 'none' {
  if (pct == null) return 'none';
  return pct >= danger ? 'danger' : pct >= warn ? 'warn' : 'ok';
}
