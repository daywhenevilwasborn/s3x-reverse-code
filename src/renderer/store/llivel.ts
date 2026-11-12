import { create } from 'zustand';
import type { Phase } from '../lib/presence';

/** What Лливель is doing with her voice right now (the office state comes from the database instead). */
export type VoiceMode = 'idle' | 'listening' | 'thinking' | 'speaking';
/** Who answers: Лливель or the Eye. Each has an orb, a voice and a Claude Code session of their own. */
export type Persona = 'llivel' | 'eye';

interface LlivelState {
  /** whose orb, voice and session the microphone and the input go to */
  who: Persona;
  setWho: (who: Persona) => void;
  mode: VoiceMode;
  /** 0..1 loudness of the voice she hears or speaks, read every frame by the 3D orb */
  level: number;
  /** speak the answers aloud */
  speakBack: boolean;
  /** last thing that went wrong with the voice, for the card */
  problem: string | null;
  /** what was said in this session, newest last (commands never reach the stored chat, so they show here) */
  lines: { id: number; role: 'me' | 'her'; text: string; who?: Persona }[];
  /** the line that floats above the microphone on every screen */
  hud: { text: string; at: number } | null;
  pushLine: (role: 'me' | 'her', text: string, who?: Persona) => void;
  setHud: (text: string | null) => void;
  setMode: (mode: VoiceMode) => void;
  setLevel: (level: number) => void;
  setSpeakBack: (on: boolean) => void;
  setProblem: (text: string | null) => void;
  /** where the presence is: asleep in its home, awake in the middle, working in the corner, presenting a report */
  phase: Phase;
  setPhase: (phase: Phase) => void;
  /** the job this presence is doing right now (a question in its session or a research), shown as the task card */
  task: PresenceTask | null;
  setTask: (task: PresenceTask | null) => void;
  patchTask: (patch: Partial<PresenceTask>) => void;
  /** finished work she offered to put on the screen («показать?»); a «да» presents it */
  offer: Offer | null;
  setOffer: (offer: Offer | null) => void;
  /** listening all the time for her name (off unless Lelouch turns it on) */
  wake: boolean;
  setWake: (on: boolean) => void;
  /** what she does unasked: work (only when called), hint (cards for questions heard), translate (Polish/English → Russian) */
  assist: AssistMode;
  setAssist: (mode: AssistMode) => void;
  /** floating over every window (the presence lives in its own small window then) */
  overlay: boolean;
  setOverlay: (on: boolean) => void;
  /** cards of the hint / translate modes, newest first */
  hints: Hint[];
  pushHint: (hint: Hint) => void;
  dropHint: (id: number) => void;
  /** the last phrase the ear heard (shown on the ear button: is it working, how did it hear the name) */
  earHeard: string;
  setEarHeard: (text: string) => void;
  /** how fast she speaks (playback rate, the pitch is kept) */
  rate: number;
  setRate: (rate: number) => void;
}

export type AssistMode = 'work' | 'hint' | 'translate';

export interface Hint {
  id: number;
  kind: 'hint' | 'translate';
  heard: string;
  lang: string;
  ru: string;
  native: string;
  at: number;
}

export interface PresenceTask {
  who: Persona;
  kind: 'session' | 'research';
  title: string;
  startedAt: number;
  steps: number;
  blocks: number;
  sources: number;
  note: string;
}

export interface Offer {
  who: Persona;
  title: string;
  text: string;
  at: number;
}

const KEY = 's3x.llivel.speakBack';
const WHO_KEY = 's3x.voice.who';
const LINES_KEY = 's3x.voice.lines';
const WAKE_KEY = 's3x.voice.wake';

type Line = LlivelState['lines'][number];

/** The dialog survives a restart and is the same in every place that shows it (the dock, the tab, the HUD). */
const initialLines = (): Line[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(LINES_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? (raw as Line[]).slice(-40) : [];
  } catch {
    return [];
  }
};
const saveLines = (lines: Line[]): void => {
  try {
    localStorage.setItem(LINES_KEY, JSON.stringify(lines.slice(-40)));
  } catch {
    // private mode or full: the dialog just does not persist
  }
};

const initialWho = (): Persona => {
  try {
    return localStorage.getItem(WHO_KEY) === 'eye' ? 'eye' : 'llivel';
  } catch {
    return 'llivel';
  }
};

const initialSpeakBack = (): boolean => {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
};

export const useLlivel = create<LlivelState>((set) => ({
  who: initialWho(),
  setWho: (who) => {
    try {
      localStorage.setItem(WHO_KEY, who);
    } catch {
      // private mode: the choice just does not persist
    }
    set({ who });
  },
  mode: 'idle',
  level: 0,
  speakBack: initialSpeakBack(),
  problem: null,
  lines: initialLines(),
  hud: null,
  pushLine: (role, text, who) =>
    set((s) => {
      const lines = [...s.lines.slice(-39), { id: Date.now() + Math.random(), role, text, who: who ?? s.who }];
      saveLines(lines);
      return { lines };
    }),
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
  phase: 'sleep',
  setPhase: (phase) => set({ phase }),
  task: null,
  setTask: (task) => set({ task }),
  patchTask: (patch) => set((s) => (s.task ? { task: { ...s.task, ...patch } } : {})),
  offer: null,
  setOffer: (offer) => set({ offer }),
  wake: (() => {
    try {
      return localStorage.getItem(WAKE_KEY) === '1';
    } catch {
      return false;
    }
  })(),
  rate: (() => {
    try {
      const v = Number(localStorage.getItem('s3x.voice.rate'));
      return v >= 0.8 && v <= 2 ? v : 1;
    } catch {
      return 1;
    }
  })(),
  setRate: (rate) => {
    try {
      localStorage.setItem('s3x.voice.rate', String(rate));
    } catch {
      // private mode: the choice just does not persist
    }
    set({ rate });
  },
  assist: (() => {
    try {
      const v = localStorage.getItem('s3x.voice.assist');
      return v === 'hint' || v === 'translate' ? v : 'work';
    } catch {
      return 'work';
    }
  })(),
  setAssist: (assist) => {
    try {
      localStorage.setItem('s3x.voice.assist', assist);
    } catch {
      // private mode: the choice just does not persist
    }
    set({ assist });
  },
  overlay: (() => {
    try {
      return localStorage.getItem('s3x.presence.overlay') === '1';
    } catch {
      return false;
    }
  })(),
  setOverlay: (overlay) => {
    try {
      localStorage.setItem('s3x.presence.overlay', overlay ? '1' : '0');
    } catch {
      // private mode: the choice just does not persist
    }
    set({ overlay });
  },
  hints: [],
  pushHint: (hint) => set((s) => ({ hints: [hint, ...s.hints].slice(0, 4) })),
  dropHint: (id) => set((s) => ({ hints: s.hints.filter((h) => h.id !== id) })),
  earHeard: '',
  setEarHeard: (earHeard) => set({ earHeard }),
  setWake: (on) => {
    try {
      localStorage.setItem(WAKE_KEY, on ? '1' : '0');
    } catch {
      // private mode: the choice just does not persist
    }
    set({ wake: on });
  },
}));

/** The other window changed the shared choices or the dialog: follow it (both windows keep one presence). */
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    const s = useLlivel.getState();
    if (e.key === LINES_KEY) useLlivel.setState({ lines: initialLines() });
    else if (e.key === WHO_KEY && e.newValue) useLlivel.setState({ who: e.newValue === 'eye' ? 'eye' : 'llivel' });
    else if (e.key === WAKE_KEY) useLlivel.setState({ wake: e.newValue === '1' });
    else if (e.key === 's3x.voice.assist' && e.newValue) useLlivel.setState({ assist: e.newValue === 'hint' || e.newValue === 'translate' ? e.newValue : 'work' });
    else if (e.key === 's3x.presence.overlay') useLlivel.setState({ overlay: e.newValue === '1' });
    else if (e.key === 's3x.voice.rate' && e.newValue) useLlivel.setState({ rate: Number(e.newValue) || s.rate });
  });
}
