import { create } from 'zustand';
import { eyeDriver } from '../components/Eye/driver';
import type { EyeState } from '../components/Eye/eye-machine';

interface EyeStore {
  /** The app's Eye: closed until the boot sequence opens it. */
  state: EyeState;
  setState: (state: EyeState) => void;
}

export const useEye = create<EyeStore>((set, get) => ({
  state: 'sleep',
  setState: (state) => {
    if (get().state === state) return;
    eyeDriver.setState(state);
    set({ state });
  },
}));
