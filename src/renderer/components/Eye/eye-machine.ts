/**
 * The Eye's state machine — a presence, not a pointer. Four aligned frames (open / half / closed /
 * alert) cross-fade into each other.
 *
 *   sleep  shut, barely there: half (700 ms) → closed (900 ms)
 *   idle   open, breathing, blinks every 5–11 s, sometimes twice
 *   alert  the sharper frame (a signal, an anomaly)
 *
 * Framework-free: timers and randomness are injected so the behaviour is testable. Consumers get
 * `onFrame(frame, ms)` = "cross-fade to this frame over ms milliseconds".
 */
export const EYE_STATES = ['sleep', 'idle', 'alert'] as const;
export type EyeState = (typeof EYE_STATES)[number];

export const EYE_FRAMES = ['open', 'half', 'closed', 'alert'] as const;
export type EyeFrame = (typeof EYE_FRAMES)[number];

export interface EyeTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface EyeMachineOptions {
  onFrame(frame: EyeFrame, ms: number): void;
  timers?: EyeTimers;
  random?: () => number;
  /** prefers-reduced-motion: no blinking, state changes are instant */
  reduced?: boolean;
  initial?: EyeState;
}

/** Blink: [frame, cross-fade ms, hold ms]. */
const BLINK: readonly [EyeFrame, number, number][] = [
  ['half', 60, 70],
  ['closed', 60, 90],
  ['half', 60, 80],
  ['open', 60, 110],
];
export const BLINK_MIN_MS = 5000;
export const BLINK_SPREAD_MS = 6000;
export const DOUBLE_BLINK_CHANCE = 0.22;
const DOUBLE_GAP_MS = 140;

const defaultTimers: EyeTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class EyeMachine {
  private current: EyeState;
  private shown: EyeFrame;
  /** pending timers of the current sequence (state change or blink) */
  private sequence: unknown[] = [];
  private blinkTimer: unknown = null;
  private running = false;
  private readonly timers: EyeTimers;
  private readonly random: () => number;

  constructor(private readonly options: EyeMachineOptions) {
    this.timers = options.timers ?? defaultTimers;
    this.random = options.random ?? Math.random;
    this.current = options.initial ?? 'idle';
    this.shown = restingFrame(this.current);
  }

  get state(): EyeState {
    return this.current;
  }

  get frame(): EyeFrame {
    return this.shown;
  }

  /** Shows the resting frame of the current state and starts the blink loop. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.show(this.shown, 0);
    this.scheduleBlink();
  }

  stop(): void {
    this.running = false;
    this.cancelSequence();
    if (this.blinkTimer !== null) this.timers.clearTimeout(this.blinkTimer);
    this.blinkTimer = null;
  }

  set(next: EyeState): void {
    if (next === this.current) return;
    const previous = this.current;
    this.current = next;
    this.cancelSequence();
    if (this.options.reduced) {
      this.show(restingFrame(next), 0);
      return;
    }
    if (next === 'sleep') {
      this.show('half', 700);
      this.after(700, () => this.show('closed', 900));
    } else if (next === 'idle') {
      if (previous === 'sleep') {
        this.show('half', 600);
        this.after(650, () => this.show('open', 800));
      } else {
        this.show('open', 260);
      }
    } else {
      this.show('alert', 160);
    }
  }

  /** One blink (or two); only while idle and nothing else is animating. */
  blink(double = false): void {
    if (this.current !== 'idle' || this.options.reduced || this.sequence.length > 0) return;
    let delay = 0;
    for (const [frame, fade, hold] of BLINK) {
      this.after(delay, () => this.show(frame, fade));
      delay += hold;
    }
    if (double) this.after(delay + DOUBLE_GAP_MS, () => this.blink(false));
  }

  private scheduleBlink(): void {
    if (!this.running || this.options.reduced) return;
    const wait = BLINK_MIN_MS + this.random() * BLINK_SPREAD_MS;
    this.blinkTimer = this.timers.setTimeout(() => {
      this.blinkTimer = null;
      if (this.current === 'idle') this.blink(this.random() < DOUBLE_BLINK_CHANCE);
      this.scheduleBlink();
    }, wait);
  }

  private after(ms: number, fn: () => void): void {
    const handle = this.timers.setTimeout(() => {
      this.sequence = this.sequence.filter((h) => h !== handle);
      fn();
    }, ms);
    this.sequence.push(handle);
  }

  private cancelSequence(): void {
    for (const handle of this.sequence) this.timers.clearTimeout(handle);
    this.sequence = [];
  }

  private show(frame: EyeFrame, ms: number): void {
    this.shown = frame;
    this.options.onFrame(frame, ms);
  }
}

/** The frame a state settles on. */
export function restingFrame(state: EyeState): EyeFrame {
  return state === 'sleep' ? 'closed' : state === 'alert' ? 'alert' : 'open';
}

export type FrameWeights = Record<EyeFrame, number>;

export const weightsOf = (frame: EyeFrame): FrameWeights => ({ open: 0, half: 0, closed: 0, alert: 0, [frame]: 1 });

/** Cross-fade rate (1/s) used by the WebGL eye for a fade of `ms` milliseconds. */
export const fadeRate = (ms: number): number => 3600 / Math.max(ms, 30);

/** Moves blend weights toward the target frame (exponential, frame-rate independent). */
export function stepWeights(current: FrameWeights, target: FrameWeights, rate: number, dt: number): FrameWeights {
  const k = 1 - Math.exp(-dt * rate);
  return {
    open: current.open + (target.open - current.open) * k,
    half: current.half + (target.half - current.half) * k,
    closed: current.closed + (target.closed - current.closed) * k,
    alert: current.alert + (target.alert - current.alert) * k,
  };
}
