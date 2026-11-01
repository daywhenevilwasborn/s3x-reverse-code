import { create } from 'zustand';

/** The report presentation (Rose-style): the reports are laid out on the screen and Лливель walks through them. */
interface StageState {
  open: boolean;
  index: number;
  show: () => void;
  hide: () => void;
  go: (index: number) => void;
}

export const useStage = create<StageState>((set) => ({
  open: false,
  index: 0,
  show: () => set({ open: true, index: 0 }),
  hide: () => set({ open: false }),
  go: (index) => set({ index: Math.max(0, index) }),
}));
