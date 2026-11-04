import type { NavTarget } from './types';

/**
 * Notification cards (the S3X Notify skin). A toast has a tone (the status dot), a kind (the label
 * `S3X://SIGNAL · <kind>`), a title and a mono meta line.
 */
export type ToastTone = 'new' | 'info' | 'neutral' | 'ok';
export type ToastKind = 'signals' | 'followUps' | 'deadlines' | 'tasks' | 'system' | 'agents';

export interface ToastInput {
  title: string;
  body: string;
  kind?: ToastKind;
  tone?: ToastTone;
  target?: NavTarget;
}

export interface ToastSpec {
  tone: ToastTone;
  /** the word after `S3X://SIGNAL ·` */
  label: string;
  title: string;
  meta: string;
}

const LABELS: Record<ToastKind, string> = { signals: 'signal', followUps: 'follow-up', deadlines: 'deadline', tasks: 'task', system: 'system', agents: 'agent' };
const TONES: Record<ToastKind, ToastTone> = { signals: 'new', followUps: 'info', deadlines: 'info', tasks: 'neutral', system: 'neutral', agents: 'ok' };

/** Dot colours of the notification palette (also the toast window's CSS). */
export const TOAST_DOT: Record<ToastTone, string> = { new: '#b0424a', info: '#9060cc', neutral: '#99a2ad', ok: '#5f9e88' };

/** Title/meta/tone of a toast; the log-style `> ` prefix of titles is dropped (the card has a label). */
export function toastSpec(input: ToastInput): ToastSpec {
  const kind = input.kind ?? 'system';
  return {
    tone: input.tone ?? TONES[kind],
    label: LABELS[kind],
    title: input.title.replace(/^>\s*/, '').trim() || '—',
    meta: input.body.trim(),
  };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MAX_TOASTS = 3;
export const TOAST_SIZE = { width: 340, height: 92 } as const;

/**
 * Window positions of a stack of toasts in the bottom-right corner of the work area; index 0 is the
 * oldest and sits at the bottom, newer ones stack upwards. At most MAX_TOASTS are laid out.
 */
export function toastLayout(workArea: Rect, count: number, size: { width: number; height: number } = TOAST_SIZE, margin = 12, gap = 4): { x: number; y: number }[] {
  const n = Math.min(Math.max(0, count), MAX_TOASTS);
  return Array.from({ length: n }, (_, i) => ({
    x: Math.round(workArea.x + workArea.width - size.width - margin),
    y: Math.round(workArea.y + workArea.height - size.height - margin - i * (size.height + gap)),
  }));
}

/** Stack after adding one: the oldest drops out beyond the limit. Returns the new list and the dropped ids. */
export function pushToast<T>(stack: readonly T[], next: T): { stack: T[]; dropped: T[] } {
  const all = [...stack, next];
  const cut = Math.max(0, all.length - MAX_TOASTS);
  return { stack: all.slice(cut), dropped: all.slice(0, cut) };
}
