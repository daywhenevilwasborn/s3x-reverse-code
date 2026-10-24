import { create } from 'zustand';

/** plain = a fact · hot = the latest event · glitch = an anomaly (violet) · error = a real failure */
export type LogTone = 'plain' | 'hot' | 'glitch' | 'error';

export interface LogLine {
  id: number;
  text: string;
  tone: LogTone;
}

interface SyslogState {
  lines: LogLine[];
  push: (text: string, tone?: LogTone) => void;
}

const KEEP = 40;
let seq = 0;

/**
 * The system log in the bottom-left corner: the Eye's own voice. Only real events write here
 * (boot, signals, replies, confirmations, the Eye's decisions) — never idle chatter.
 */
export const useSyslog = create<SyslogState>((set, get) => ({
  lines: [],
  push: (text, tone = 'plain') => {
    const line = text.trim();
    if (!line) return;
    const last = get().lines.at(-1);
    if (last && last.text === line) return; // the same line twice in a row says nothing new
    set({ lines: [...get().lines.slice(-(KEEP - 1)), { id: ++seq, text: line, tone }] });
  },
}));

export const syslog = (text: string, tone?: LogTone): void => useSyslog.getState().push(text, tone);
