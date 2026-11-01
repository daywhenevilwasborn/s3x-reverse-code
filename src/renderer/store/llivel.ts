import { create } from 'zustand';

/** What Лливель is doing with her voice right now (the office state comes from the database instead). */
export type VoiceMode = 'idle' | 'listening' | 'thinking' | 'speaking';

interface LlivelState {
  mode: VoiceMode;
  /** 0..1 loudness of the voice she hears or speaks, read every frame by the 3D orb */
  level: number;
  /** speak the answers aloud */
  speakBack: boolean;
  /** last thing that went wrong with the voice, for the card */
  problem: string | null;
  /** what was said in this session, newest last (commands never reach the stored chat, so they show here) */
  lines: { id: number; role: 'me' | 'her'; text: string }[];
  /** the line that floats above the microphone on every screen */
  hud: { text: string; at: number } | null;
  pushLine: (role: 'me' | 'her', text: string) => void;
  setHud: (text: string | null) => void;
  setMode: (mode: VoiceMode) => void;
  setLevel: (level: number) => void;
  setSpeakBack: (on: boolean) => void;
  setProblem: (text: string | null) => void;
}

const KEY = 's3x.llivel.speakBack';

const initialSpeakBack = (): boolean => {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
};

export const useLlivel = create<LlivelState>((set) => ({
  mode: 'idle',
  level: 0,
  speakBack: initialSpeakBack(),
  problem: null,
  lines: [],
  hud: null,
  pushLine: (role, text) => set((s) => ({ lines: [...s.lines.slice(-19), { id: Date.now() + Math.random(), role, text }] })),
  setHud: (text) => set({ hud: text ? { text, at: Date.now() } : null }),
  setMode: (mode) => set({ mode }),
  setLevel: (level) => set({ level }),
  setSpeakBack: (on) => {
    try {
      localStorage.setItem(KEY, on ? '1' : '0');
    } catch {
      // private mode: the choice just does not persist
    }
    set({ speakBack: on });
  },
  setProblem: (problem) => set({ problem }),
}));
