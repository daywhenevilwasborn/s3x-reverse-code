import { createAttention, poseOf, stepAttention, type Gaze } from './attention';
import { EyeMachine, restingFrame, type EyeFrame, type EyeState } from './eye-machine';

type FrameListener = (frame: EyeFrame, ms: number) => void;
type TickListener = (dt: number, time: number) => void;

export function prefersReducedMotion(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.dataset['motion'] === 'reduced' || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
}

/**
 * The one Eye of the app. Every <Eye> on screen (title bar, scene, dock, empty states) follows the
 * same state, blink and gaze, so it reads as one presence. One requestAnimationFrame loop drives
 * the gaze and the WebGL eyes; it runs only while someone listens and stops while the window is
 * hidden or minimised.
 */
class EyeDriver {
  private machine: EyeMachine | null = null;
  private readonly frameListeners = new Set<FrameListener>();
  private readonly tickListeners = new Set<TickListener>();
  private attention = createAttention();
  private focusGaze: Gaze | null = null;
  private glance: { gaze: Gaze; until: number } | null = null;
  private pointer: Gaze = { x: 0, y: 0 };
  private raf = 0;
  private last = 0;
  private time = 0;
  private wired = false;
  private reduced = false;

  state: EyeState = 'sleep';
  frame: EyeFrame = 'closed';
  frameMs = 0;
  /** current head pose (radians) and smoothed gaze */
  readonly pose = { yaw: 0, pitch: 0, x: 0, y: 0 };

  private ensure(): EyeMachine {
    if (this.machine) return this.machine;
    this.reduced = prefersReducedMotion();
    this.machine = new EyeMachine({
      initial: this.state,
      reduced: this.reduced,
      onFrame: (frame, ms) => {
        this.frame = frame;
        this.frameMs = ms;
        for (const listener of this.frameListeners) listener(frame, ms);
      },
    });
    this.frame = restingFrame(this.state);
    this.machine.start();
    this.wire();
    return this.machine;
  }

  private wire(): void {
    if (this.wired || typeof window === 'undefined') return;
    this.wired = true;
    window.addEventListener('pointermove', (e) => {
      this.pointer = { x: (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1, y: (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1 };
    });
    document.addEventListener('visibilitychange', () => (document.hidden ? this.halt() : this.run()));
  }

  setState(state: EyeState): void {
    this.state = state;
    this.ensure().set(state);
  }

  /** Re-reads the reduced-motion preference (the setting can change at runtime). */
  refreshMotion(): void {
    const reduced = prefersReducedMotion();
    if (!this.machine || reduced === this.reduced) return;
    this.machine.stop();
    this.machine = null;
    this.ensure();
  }

  /** Strong attention: the hovered or selected thing. `null` releases it. */
  focus(gaze: Gaze | null): void {
    this.focusGaze = gaze;
  }

  /** A short look toward the latest event. */
  glanceAt(gaze: Gaze, ms = 2400): void {
    this.glance = { gaze, until: performance.now() + ms };
  }

  onFrame(listener: FrameListener): () => void {
    this.ensure();
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  onTick(listener: TickListener): () => void {
    this.ensure();
    this.tickListeners.add(listener);
    this.run();
    return () => {
      this.tickListeners.delete(listener);
      if (this.tickListeners.size === 0) this.halt();
    };
  }

  private run(): void {
    if (this.raf || this.tickListeners.size === 0 || (typeof document !== 'undefined' && document.hidden)) return;
    this.last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min((now - this.last) / 1000, 0.05);
      this.last = now;
      this.time += dt;
      const glance = this.glance && now < this.glance.until ? this.glance.gaze : null;
      this.attention = stepAttention(this.attention, dt, { target: this.focusGaze ?? glance, pointer: this.pointer, still: this.reduced });
      const pose = poseOf(this.attention);
      this.pose.yaw = pose.yaw;
      this.pose.pitch = pose.pitch;
      this.pose.x = this.attention.x;
      this.pose.y = this.attention.y;
      for (const listener of this.tickListeners) listener(dt, this.time);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private halt(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
}

export const eyeDriver = new EyeDriver();

/** A private machine for an <Eye state="…"> that shows its own state (e.g. a sleeping mini eye). */
export function localMachine(state: EyeState, onFrame: FrameListener): EyeMachine {
  const machine = new EyeMachine({ initial: state, reduced: prefersReducedMotion(), onFrame });
  machine.start();
  return machine;
}
