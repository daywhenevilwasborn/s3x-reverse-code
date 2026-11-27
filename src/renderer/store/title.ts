import { create } from 'zustand';

/**
 * The title screen (components/Title): shown when REVERSE starts, and again on demand (the titlebar's mark of the
 * void, the palette). `returning`: opened from inside REVERSE — nothing to load, the bar is full at once.
 */
interface TitleState {
  open: boolean;
  returning: boolean;
  show: () => void;
  hide: () => void;
}

export const useTitle = create<TitleState>()((set) => ({
  open: true,
  returning: false,
  show: () => set({ open: true, returning: true }),
  hide: () => set({ open: false }),
}));
