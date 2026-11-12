import { create } from 'zustand';
import type { Persona } from './llivel';

/** One report that was put on the screen: an answer of a session, or the office's finished work. */
export interface StageReport {
  id: string;
  who: Persona;
  title: string;
  text: string;
  at: number;
}

/** The report presentation (Rose-style): the report is laid out on the screen and she walks through it. */
interface StageState {
  open: boolean;
  index: number;
  /** what is on the screen; null = the office's latest finished work */
  report: StageReport | null;
  /** «разложи»: blocks sorted by kind (charts and numbers first) instead of in reading order */
  tidy: boolean;
  /** the list of earlier reports instead of the blocks */
  history: boolean;
  /** reports shown before, newest first (kept for «история») */
  past: StageReport[];
  show: (report?: StageReport | null) => void;
  hide: () => void;
  go: (index: number) => void;
  setTidy: (on: boolean) => void;
  setHistory: (on: boolean) => void;
}

const KEY = 's3x.stage.past';

const loadPast = (): StageReport[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? (raw as StageReport[]).slice(0, 20) : [];
  } catch {
    return [];
  }
};

export const useStage = create<StageState>((set) => ({
  open: false,
  index: 0,
  report: null,
  tidy: false,
  history: false,
  past: loadPast(),
  show: (report = null) =>
    set((s) => {
      if (!report) return { open: true, index: 0, report: null, history: false };
      const past = [report, ...s.past.filter((p) => p.id !== report.id)].slice(0, 20);
      try {
        localStorage.setItem(KEY, JSON.stringify(past));
      } catch {
        // full or private: history just does not persist
      }
      return { open: true, index: 0, report, history: false, past };
    }),
  hide: () => set({ open: false, history: false }),
  go: (index) => set({ index: Math.max(0, index) }),
  setTidy: (tidy) => set({ tidy }),
  setHistory: (history) => set({ history }),
}));
