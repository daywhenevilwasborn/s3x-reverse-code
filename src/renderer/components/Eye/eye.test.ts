import { describe, expect, it } from 'vitest';
import { trayEyeState } from '@shared/eye';
import { transitionDirection } from '../../lib/transition';
import { clamp1, createAttention, gazeToward, MAX_PITCH, MAX_YAW, poseOf, stepAttention } from './attention';
import { EyeMachine, restingFrame, stepWeights, weightsOf, type EyeFrame, type EyeTimers } from './eye-machine';

/** Deterministic timers: run(ms) fires everything due within ms. */
class FakeTimers implements EyeTimers {
  now = 0;
  private id = 0;
  private items = new Map<number, { at: number; fn: () => void }>();
  setTimeout(fn: () => void, ms: number): unknown {
    this.items.set(++this.id, { at: this.now + ms, fn });
    return this.id;
  }
  clearTimeout(h: unknown): void {
    this.items.delete(h as number);
  }
  run(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const next = [...this.items.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.items.delete(next[0]);
      this.now = next[1].at;
      next[1].fn();
    }
    this.now = end;
  }
}

function setup(opts: { reduced?: boolean; random?: () => number } = {}) {
  const timers = new FakeTimers();
  const frames: EyeFrame[] = [];
  const machine = new EyeMachine({ timers, reduced: opts.reduced ?? false, random: opts.random ?? (() => 0.5), onFrame: (f) => frames.push(f) });
  machine.start();
  return { timers, frames, machine };
}

describe('eye machine', () => {
  it('starts open and blinks every 5–11 s through half/closed/half/open', () => {
    const { timers, frames } = setup();
    expect(frames).toEqual(['open']);
    timers.run(4900);
    expect(frames).toEqual(['open']);
    timers.run(4000); // the dice give 5000 + 0.5 * 6000 = 8 s, the blink itself takes ~0.4 s
    expect(frames).toEqual(['open', 'half', 'closed', 'half', 'open']);
  });

  it('blinks twice when the dice say so', () => {
    const rolls = [0, 0.1, 0, 0.9];
    let i = 0;
    const { timers, frames } = setup({ random: () => rolls[Math.min(i++, rolls.length - 1)]! });
    timers.run(6500);
    expect(frames.filter((f) => f === 'closed')).toHaveLength(2);
  });

  it('sleeps through half to closed, wakes through half to open, alerts at once', () => {
    const { timers, frames, machine } = setup();
    frames.length = 0;
    machine.set('sleep');
    timers.run(800);
    expect(frames).toEqual(['half', 'closed']);
    frames.length = 0;
    machine.set('idle');
    timers.run(700);
    expect(frames).toEqual(['half', 'open']);
    frames.length = 0;
    machine.set('alert');
    expect(frames).toEqual(['alert']);
    expect(machine.state).toBe('alert');
  });

  it('does not blink while asleep or alert, and a state change cancels a blink in progress', () => {
    const { timers, frames, machine } = setup();
    machine.set('alert');
    frames.length = 0;
    timers.run(20_000);
    expect(frames).toEqual([]);
    machine.set('idle');
    timers.run(300);
    machine.blink();
    timers.run(60);
    frames.length = 0;
    machine.set('sleep');
    timers.run(2000);
    expect(frames).toEqual(['half', 'closed']);
  });

  it('reduced motion: instant states, no blinking', () => {
    const { timers, frames, machine } = setup({ reduced: true });
    timers.run(30_000);
    expect(frames).toEqual(['open']);
    machine.set('sleep');
    expect(frames.at(-1)).toBe('closed');
    expect(restingFrame('alert')).toBe('alert');
  });

  it('cross-fade weights converge on the target frame', () => {
    let w = weightsOf('open');
    for (let i = 0; i < 60; i += 1) w = stepWeights(w, weightsOf('closed'), 20, 0.02);
    expect(w.closed).toBeGreaterThan(0.99);
    expect(w.open).toBeLessThan(0.01);
  });
});

describe('attention', () => {
  it('turns strongly toward a target and is bounded by yaw/pitch limits', () => {
    let s = createAttention();
    for (let i = 0; i < 200; i += 1) s = stepAttention(s, 0.016, { target: { x: 5, y: -5 } });
    const pose = poseOf(s);
    expect(pose.yaw).toBeCloseTo(MAX_YAW, 1);
    expect(pose.pitch).toBeCloseTo(-MAX_PITCH, 1);
  });

  it('wanders to a new place every 2–4.5 s and returns to the target when released', () => {
    const rolls = [0.5, 1, 1, 0.5, 0, 0];
    let i = 0;
    const random = () => rolls[i++ % rolls.length]!;
    let s = createAttention();
    s = stepAttention(s, 0.016, { target: null }, random);
    expect(s.hold).toBeGreaterThanOrEqual(2);
    expect(s.hold).toBeLessThanOrEqual(4.5);
    expect(s.wanderX).toBeCloseTo(0.7);
    const held = s.hold;
    s = stepAttention(s, 1, { target: null }, random);
    expect(s.hold).toBeCloseTo(held - 1);
  });

  it('keeps still under reduced motion and clamps junk input', () => {
    let s = createAttention();
    for (let i = 0; i < 50; i += 1) s = stepAttention(s, 0.05, { target: null, still: true });
    expect(Math.abs(s.x)).toBeLessThan(1e-6);
    expect(clamp1(NaN)).toBe(0);
    expect(gazeToward({ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 500, y: 500 })).toEqual({ x: 1, y: 0 });
  });
});

describe('page transitions and tray eye', () => {
  const order = ['dashboard', 'leads', 'templates'];
  it('goes deeper from the right, back from the left, fades otherwise', () => {
    expect(transitionDirection(order, 'dashboard', 'templates')).toBe('forward');
    expect(transitionDirection(order, 'templates', 'leads')).toBe('back');
    expect(transitionDirection(order, null, 'leads')).toBe('none');
    expect(transitionDirection(order, 'leads', 'nowhere')).toBe('none');
  });

  it('tray eye: alert when something waits, idle when visible, sleep when hidden', () => {
    expect(trayEyeState({ pending: 1, unreadSignals: 0, windowVisible: false })).toBe('alert');
    expect(trayEyeState({ pending: 0, unreadSignals: 0, windowVisible: true })).toBe('idle');
    expect(trayEyeState({ pending: 0, unreadSignals: 0, windowVisible: false })).toBe('sleep');
  });
});
