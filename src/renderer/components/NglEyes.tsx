import { useEffect, useRef } from 'react';
import { prefersReducedMotion } from './Eye/driver';

/**
 * The Eye's living eyes (NGL): the chrome thorn pair drawn from the eye symbol, animated once (Omni, 24 fps) and given
 * behaviour here, so they never loop the same way twice. Frames 0–40 are rest, 40–70 a full blink (shut at ~55).
 * Each eye is its own canvas: they blink together, but the right one sometimes lags by a frame or two, and rarely only
 * the dark one blinks. They follow the pointer and, when it rests, look around in short jumps (saccades).
 *
 * `mood` follows what the Eye does: sleep — the lids sink and breathe almost shut; work — few, quick blinks; alert —
 * frequent blinks, a slightly wider look.
 */
export type NglMood = 'sleep' | 'idle' | 'work' | 'alert';

const urls = import.meta.glob<string>('../assets/ngl/*.webp', { eager: true, query: '?url', import: 'default' });
const N = 71;
const frameUrl = (side: 'l' | 'r', i: number) => urls[`../assets/ngl/${side}${String(i).padStart(2, '0')}.webp`] ?? '';

const IDLE: [number, number] = [0, 40];
const BLINK = { start: 40, closed: 55, end: 70 };

interface Mood {
  every: [number, number];
  speed: [number, number];
  hold: [number, number];
  double: number;
  half: number;
  wander: number;
  scale: number;
}
const MOODS: Record<NglMood, Mood> = {
  idle: { every: [2.8, 7], speed: [2, 2.8], hold: [0, 0.06], double: 0.15, half: 0.1, wander: 1, scale: 1 },
  work: { every: [6, 12], speed: [2.6, 3.2], hold: [0, 0.03], double: 0.05, half: 0.05, wander: 0.35, scale: 1 },
  alert: { every: [0.9, 2.6], speed: [3, 3.6], hold: [0, 0.02], double: 0.4, half: 0.15, wander: 1.6, scale: 1.035 },
  sleep: { every: [1e9, 1e9], speed: [1.6, 1.6], hold: [0, 0], double: 0, half: 0, wander: 0.1, scale: 0.99 },
};

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const chance = (p: number) => Math.random() < p;
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

/** [frame, seconds] — leaf through frames; with 'cut' — dissolve the current frame into that one (jumps between parts of the clip). */
type Key = [number, number] | [number, number, 'cut'];

class OneEye {
  pos = rnd(IDLE[0], IDLE[1]);
  private dir = 1;
  private seq: { keys: Key[]; i: number; t: number; from: number; entered: number } | null = null;
  private ghost: { frame: number; a: number; rate: number } | null = null;
  private lid = 0;
  constructor(
    private readonly g: CanvasRenderingContext2D,
    private readonly f: (HTMLImageElement | null)[],
  ) {}
  get busy() {
    return this.seq !== null;
  }
  play(keys: Key[], delay: number) {
    this.seq = { keys, i: 0, t: -delay, from: this.pos, entered: -1 };
  }
  update(dt: number, idleSpeed: number, sleeping: boolean) {
    if (this.ghost) {
      this.ghost.a -= dt * this.ghost.rate;
      if (this.ghost.a <= 0) this.ghost = null;
    }
    const s = this.seq;
    if (s) {
      if (s.t < 0) {
        s.t += dt;
        this.idle(dt, idleSpeed);
        if (s.t >= 0) s.t = 0;
        return;
      }
      const key = s.keys[s.i];
      if (!key) {
        this.seq = null;
        return;
      }
      const [fr, dur, mode] = key;
      if (s.entered !== s.i) {
        s.entered = s.i;
        s.from = this.pos;
        if (mode === 'cut') {
          this.ghost = { frame: this.pos, a: 1, rate: dur > 0 ? 1 / dur : 99 };
          this.pos = fr;
        }
      }
      s.t += dt;
      const k = dur ? Math.min(1, s.t / dur) : 1;
      if (mode !== 'cut') this.pos = s.from + (fr - s.from) * ease(k);
      if (k >= 1) {
        s.i++;
        s.t = 0;
      }
      return;
    }
    if (sleeping || this.lid > 0) {
      // asleep: the lids sink and breathe almost shut; waking: they lift again
      this.lid = sleeping ? Math.min(1, this.lid + dt * 0.5) : Math.max(0, this.lid - dt * 1.6);
      const breath = Math.sin(performance.now() / 1400) * 1.5 * this.lid;
      this.pos = IDLE[1] + (BLINK.closed - IDLE[1]) * this.lid + breath;
      return;
    }
    this.idle(dt, idleSpeed);
  }
  private idle(dt: number, speed: number) {
    this.pos += this.dir * dt * 24 * speed;
    if (this.pos >= IDLE[1]) [this.pos, this.dir] = [IDLE[1], -1];
    if (this.pos <= IDLE[0]) [this.pos, this.dir] = [IDLE[0], 1];
  }
  draw() {
    const { g, f } = this;
    const W = g.canvas.width;
    const H = g.canvas.height;
    const i = Math.max(0, Math.min(N - 1, this.pos));
    const a = Math.floor(i);
    const k = i - a;
    g.clearRect(0, 0, W, H);
    const fa = f[a];
    const fb = f[Math.min(N - 1, a + 1)];
    if (fa) g.drawImage(fa, 0, 0, W, H);
    if (k > 0.01 && fb) {
      g.globalAlpha = k;
      g.drawImage(fb, 0, 0, W, H);
    }
    const gh = this.ghost && f[Math.round(this.ghost.frame)];
    if (this.ghost && gh) {
      g.globalAlpha = Math.max(0, this.ghost.a);
      g.drawImage(gh, 0, 0, W, H);
    }
    g.globalAlpha = 1;
  }
}

function load(side: 'l' | 'r'): HTMLImageElement[] {
  return Array.from({ length: N }, (_, i) => {
    const im = new Image();
    im.decoding = 'async';
    im.src = frameUrl(side, i);
    return im;
  });
}

export function NglEyes({ mood = 'idle', className }: { mood?: NglMood; className?: string }) {
  const root = useRef<HTMLDivElement>(null);
  const left = useRef<HTMLCanvasElement>(null);
  const right = useRef<HTMLCanvasElement>(null);
  const moodRef = useRef(mood);
  const control = useRef<{ setMood(m: NglMood): void; poke(): void } | null>(null);

  useEffect(() => {
    const el = root.current;
    const lc = left.current?.getContext('2d');
    const rc = right.current?.getContext('2d');
    if (!el || !lc || !rc) return;
    const reduced = prefersReducedMotion();
    const L = new OneEye(lc, load('l'));
    const R = new OneEye(rc, load('r'));
    let current: NglMood = moodRef.current;
    let nextBlink = rnd(1.5, 3);
    const gaze = { x: 0, y: 0, tx: 0, ty: 0 };
    let lastMouse = 0;
    let nextSaccade = 0;
    let pulse = 0;
    let scale = 1;
    const timers = new Set<number>();
    const later = (fn: () => void, ms: number) => {
      const t = window.setTimeout(() => {
        timers.delete(t);
        fn();
      }, ms);
      timers.add(t);
    };

    const blink = ({ speed, hold = 0, half = false, wink = null }: { speed?: number; hold?: number; half?: boolean; wink?: 'L' | null } = {}): number => {
      const M = MOODS[current];
      const sp = speed ?? rnd(...M.speed);
      const down = (BLINK.closed - BLINK.start) / 24 / sp;
      const up = (BLINK.end - BLINK.closed) / 24 / sp;
      const target = half ? BLINK.start + (BLINK.closed - BLINK.start) * 0.55 : BLINK.closed;
      const keys: Key[] = half
        ? [[BLINK.start, 0.08, 'cut'], [target, down * 0.6], [target, hold], [BLINK.start, down * 0.6], [IDLE[1], 0.15, 'cut']]
        : [[BLINK.start, 0.08, 'cut'], [target, down], [target, hold], [BLINK.end, up], [IDLE[1], 0.2, 'cut']];
      const lag = chance(0.6) ? rnd(0, 0.06) : 0;
      L.play(keys, 0);
      if (wink !== 'L') R.play(keys, lag);
      return (down + up + hold + 0.3 + lag) * 1000;
    };

    control.current = {
      setMood(m) {
        const wasAsleep = current === 'sleep';
        current = m;
        nextBlink = m === 'sleep' ? 1e9 : rnd(0.3, 1.2);
        if (wasAsleep && m !== 'sleep') later(() => blink({ speed: 1.6 }), 700);
      },
      poke() {
        if (current === 'sleep') return;
        const ms = blink({ speed: 3.4 });
        later(() => blink({ speed: 3.4 }), ms);
        pulse = 1.5;
      },
    };

    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      gaze.tx = Math.max(-1, Math.min(1, ((e.clientX - (r.left + r.width / 2)) / window.innerWidth) * 2));
      gaze.ty = Math.max(-1, Math.min(1, ((e.clientY - (r.top + r.height / 2)) / window.innerHeight) * 2));
      lastMouse = performance.now();
    };
    window.addEventListener('pointermove', onMove);

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const M = MOODS[current];
      if (!reduced) {
        nextBlink -= dt;
        if (nextBlink <= 0 && !L.busy && !R.busy) {
          const half = chance(M.half);
          const wink = chance(0.03) ? 'L' : null; // rarely only the dark one — the reverse side winks
          const ms = blink({ half, wink, hold: rnd(...M.hold) });
          if (!half && !wink && chance(M.double)) later(() => blink({ speed: rnd(3, 3.6) }), ms + rnd(0, 120));
          nextBlink = rnd(...M.every);
        }
        if (now - lastMouse > 2500 && now > nextSaccade) {
          gaze.tx = rnd(-0.6, 0.6) * M.wander;
          gaze.ty = rnd(-0.3, 0.3) * M.wander;
          nextSaccade = now + rnd(900, 3200);
        }
      }
      const k = 1 - Math.pow(0.0005, dt);
      gaze.x += (gaze.tx - gaze.x) * k;
      gaze.y += (gaze.ty - gaze.y) * k;
      pulse = Math.max(0, pulse - dt * 2.5);
      scale += (M.scale + Math.sin(now / 2600) * 0.006 + pulse * 0.02 - scale) * Math.min(1, dt * 6);
      const sleeping = current === 'sleep';
      const idleSpeed = sleeping || reduced ? 0 : 0.55 + Math.sin(now / 5000) * 0.15;
      L.update(dt, idleSpeed, sleeping);
      R.update(dt, idleSpeed, sleeping);
      L.draw();
      R.draw();
      el.style.setProperty('--ngl-gx', `${(gaze.x * 10).toFixed(2)}px`);
      el.style.setProperty('--ngl-gy', `${(gaze.y * 6).toFixed(2)}px`);
      el.style.setProperty('--ngl-rot', `${(gaze.x * 1.2).toFixed(2)}deg`);
      el.style.setProperty('--ngl-s', scale.toFixed(4));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMove);
      for (const t of timers) clearTimeout(t);
      control.current = null;
    };
  }, []);

  useEffect(() => {
    moodRef.current = mood;
    control.current?.setMood(mood);
  }, [mood]);

  return (
    <div ref={root} className={['ngl', className].filter(Boolean).join(' ')} aria-hidden onPointerDown={() => control.current?.poke()}>
      <canvas ref={left} className="ngl__eye ngl__eye--l" width={384} height={384} />
      <canvas ref={right} className="ngl__eye ngl__eye--r" width={384} height={384} />
    </div>
  );
}
