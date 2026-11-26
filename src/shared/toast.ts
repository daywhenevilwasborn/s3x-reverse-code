import cards from './toast-cards.json';
import type { NavTarget } from './types';

/**
 * Notification cards (the S3X Notify skin). A toast has a tone (the status dot), a kind (the label
 * `S3X://SIGNAL · <kind>`), a title and a mono meta line.
 *
 * In the chrome skin each card is a chrome capsule from Lelouch's notification sheets (26.11), and the four
 * families are not shuffled: the ornament says who speaks, the colour what it means.
 *   gold   champagne glass, filigree   signals: the outside world (new orders, visits to the portfolio)
 *   blue   blue glass, claws           agents: Лливель and the Eye (done, waiting for you)
 *   flame  molten silver tendrils      follow-ups, deadlines, tasks: what is to be done
 *   swirl  silver double swirls        system: the program itself
 * and red glass for an alarm (something broke, a stranger on the debug port), in the family of whoever raises it.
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

export type ToastLook = 'swirl' | 'flame' | 'gold' | 'blue';

export interface ToastSpec {
  tone: ToastTone;
  /** the chrome card family (see above) */
  look: ToastLook;
  /** red glass: something broke or a stranger is at the door */
  alarm: boolean;
  /** stays lit: someone waits for an answer */
  waiting: boolean;
  /** the word after `S3X://SIGNAL ·` */
  label: string;
  title: string;
  meta: string;
}

const LABELS: Record<ToastKind, string> = { signals: 'signal', followUps: 'follow-up', deadlines: 'deadline', tasks: 'task', system: 'system', agents: 'agent' };
const TONES: Record<ToastKind, ToastTone> = { signals: 'new', followUps: 'info', deadlines: 'info', tasks: 'neutral', system: 'neutral', agents: 'ok' };
const LOOKS: Record<ToastKind, ToastLook> = { signals: 'gold', agents: 'blue', followUps: 'flame', deadlines: 'flame', tasks: 'flame', system: 'swirl' };

/** Dot colours of the notification palette (also the toast window's CSS). */
export const TOAST_DOT: Record<ToastTone, string> = { new: '#b0424a', info: '#9060cc', neutral: '#99a2ad', ok: '#5f9e88' };

/** Title/meta/tone of a toast; the log-style `> ` prefix of titles is dropped (the card has a label). */
export function toastSpec(input: ToastInput): ToastSpec {
  const kind = input.kind ?? 'system';
  const tone = input.tone ?? TONES[kind];
  return {
    tone,
    look: LOOKS[kind],
    alarm: kind === 'system' && tone === 'new',
    waiting: kind === 'agents' && tone === 'info',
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

/** The chrome card on screen: the capsule is the same size in every family, the ornaments differ around it. */
export const CARD = { bodyH: 60, capsuleW: 340, pad: 10 } as const;
export const CARD_LOOKS: readonly ToastLook[] = ['swirl', 'flame', 'gold', 'blue'];

export interface CardBox {
  width: number;
  height: number;
  /** from the window's left and right edges to the capsule */
  capL: number;
  capR: number;
}

/** The window of a chrome card of this family (the card with its ornaments and room for its glow). */
export function cardBox(look: ToastLook): CardBox {
  const g = cards.cards[look];
  const k = CARD.bodyH / cards.bodyPx;
  const capL = g.body[0]! * k + CARD.pad;
  const capR = (g.w - g.body[2]!) * k + CARD.pad;
  return { width: Math.round(CARD.capsuleW + capL + capR), height: Math.round(g.h * k + 2 * CARD.pad), capL, capR };
}

/**
 * Window rectangles of a stack of toasts, oldest at the bottom. Chrome cards (those with `capR`) are lined up by their
 * capsules, so the ornaments of every family hang around one straight column; plain cards keep to the right edge.
 * The column keeps only as far from the edge as the widest ornament among the cards on screen needs (26.11: lined up
 * for the widest of all families, a lone card stood a hand's width from the edge). The transparent room around
 * neighbouring chrome cards overlaps.
 */
export function stackToasts(workArea: Rect, items: readonly { width: number; height: number; capR?: number }[], margin = 12): { x: number; y: number }[] {
  const right = workArea.x + workArea.width - margin;
  let bottom = workArea.y + workArea.height - margin;
  const shown = items.slice(-MAX_TOASTS);
  const capR = Math.max(0, ...shown.map((i) => i.capR ?? 0));
  return shown.map((item) => {
    const x = item.capR === undefined ? right - item.width : right - capR + item.capR - item.width;
    const y = bottom - item.height;
    bottom = y + (item.capR === undefined ? -4 : CARD.pad);
    return { x: Math.round(x), y: Math.round(y) };
  });
}
