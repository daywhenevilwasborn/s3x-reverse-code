/*
 * The falls of the rocks the black hole eats and the dust drawn into it (30.11, worked out once a frame here instead
 * of in every pixel of the shaders: the first try did it per pixel and the title screen stuttered on his PC).
 *
 * Rocks (blackhole.ts): in the hole's own units (its radius is 1, the disk in the xz-plane). Each falls for 24–40 s
 * from 15–19.5 radii on its own spiral, starts tilted out of the disk and settles into it, is pulled long by the tides
 * on its last turns and goes in at the disk's inner edge, leaving a flare there that the gas carries on. Then it comes
 * again from somewhere else, without end.
 *
 * Dust (stage.ts): 56 motes in screen-height units round the hole's place on the screen, on flattened spirals.
 */

const TAU = Math.PI * 2;
const fract = (x: number) => x - Math.floor(x);
const hash3 = (x: number, y: number, z: number) => fract(Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453);
const hash2 = (x: number, y: number) => fract(Math.sin(x * 127.1 + y * 311.7) * 43758.5453);
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export const ROCKS = 12;
/** Where the falls end (inside the innermost orbit) and where a rock counts as gone into the disk. */
const R_END = 1.7;
const R_IN = 3.6;

type V3 = [number, number, number];

/** One fall at its share s (0..1): the radius shrinks slowly then fast, the angle runs with the gas faster and faster. */
export function rockPath(s: number, seed: number, r0: number): V3 {
  const r = r0 + (R_END - r0) * Math.pow(s, 1.55);
  const phi = seed * TAU - TAU * (0.55 + 1.1 * fract(seed * 3.7)) * Math.pow(s, 2.4) - s * 1.1;
  const inc = (fract(seed * 7.13) - 0.5) * 1.5 * (1 - s) * (1 - s);
  const x = r * Math.cos(phi), z = r * Math.sin(phi);
  return [x, -z * Math.sin(inc), z * Math.cos(inc)];
}

/** The share of the fall at which it reaches the disk's inner edge. */
const entryShare = (r0: number) => Math.pow((r0 - R_IN) / (r0 - R_END), 1 / 1.55);

export interface RockFrame {
  /** 7 vec4 per rock, as the shader's uniform arrays: rkP, rkV, rkT, rkU, rkB, rkS, flare */
  P: Float32Array;
  V: Float32Array;
  T: Float32Array;
  U: Float32Array;
  B: Float32Array;
  S: Float32Array;
  F: Float32Array;
}

export const newRockFrame = (): RockFrame => ({
  P: new Float32Array(ROCKS * 4),
  V: new Float32Array(ROCKS * 4),
  T: new Float32Array(ROCKS * 4),
  U: new Float32Array(ROCKS * 4),
  B: new Float32Array(ROCKS * 4),
  S: new Float32Array(ROCKS * 4),
  F: new Float32Array(ROCKS * 4),
});

const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Fills `out` with every rock at the time t (seconds). */
export function rocksAt(t: number, out: RockFrame): RockFrame {
  for (let k = 0; k < ROCKS; k += 1) {
    const L = 24 + 16 * hash3(k, 3.1, 0.7);
    const tt = t + hash3(k, 9.2, 1.3) * L;
    const cyc = Math.floor(tt / L);
    const s = fract(tt / L);
    const seed = hash3(k, cyc, 4.4);
    const r0 = 15 + 4.5 * hash3(k, cyc, 8.8);
    const c = rockPath(s, seed, r0);
    const back = rockPath(Math.max(s - 0.004, 0), seed, r0);
    let vx = c[0] - back[0], vy = c[1] - back[1], vz = c[2] - back[2];
    const vl = Math.hypot(vx, vy, vz);
    if (vl > 1e-6) {
      vx /= vl;
      vy /= vl;
      vz /= vl;
    } else {
      vx = 1;
      vy = 0;
      vz = 0;
    }
    const r = Math.hypot(c[0], c[1], c[2]);
    const size = 0.24 + 0.4 * Math.pow(hash3(k, cyc, 2.2), 2);
    const heat = smooth(8.5, 2.6, r);
    const stretch = 1 + 5 * Math.pow(smooth(6.5, 2.0, r), 1.5);
    const live = smooth(0, 0.07, s) * (1 - smooth(0.92, 1, s));
    // the tail follows the fall back along its own curve, longer as it burns
    const ds = 0.006 + 0.03 * heat;
    const t1 = rockPath(Math.max(s - ds, 0), seed, r0);
    const t2 = rockPath(Math.max(s - 2 * ds, 0), seed, r0);
    const centre: V3 = [(c[0] + t1[0] + t2[0]) / 3, (c[1] + t1[1] + t2[1]) / 3, (c[2] + t1[2] + t2[2]) / 3];
    const reach = Math.max(dist(centre, c), dist(centre, t1), dist(centre, t2));
    const bound = live > 0.01 ? reach + size * 1.25 * stretch + 0.65 : 0;
    const i = k * 4;
    out.P.set([c[0], c[1], c[2], size], i);
    out.V.set([vx, vy, vz, stretch], i);
    out.T.set([t1[0], t1[1], t1[2], heat], i);
    out.U.set([t2[0], t2[1], t2[2], live], i);
    out.B.set([centre[0], centre[1], centre[2], bound], i);
    out.S.set([seed, r, Math.hypot(centre[0], centre[1], centre[2]), 0], i);
    // the flare of the latest entry: this fall's if it is past the edge, else the one before
    const entry = (cy: number) => {
      const sd = hash3(k, cy, 4.4), rr = 15 + 4.5 * hash3(k, cy, 8.8);
      const se = entryShare(rr);
      const p = rockPath(se, sd, rr);
      return { se, angle: Math.atan2(p[2], p[0]), size: 0.24 + 0.4 * Math.pow(hash3(k, cy, 2.2), 2) };
    };
    const now = entry(cyc);
    const e = s >= now.se ? now : entry(cyc - 1);
    const age = s >= now.se ? (s - now.se) * L : (s + 1 - e.se) * L;
    const strength = age < 9 ? (0.7 + 1.3 * e.size) * smooth(0, 0.25, age) : 0;
    out.F.set([e.angle, age, R_IN, strength], i);
  }
  return out;
}

export const MOTES = 56;

/** The dust round the hole on the screen at time t: per mote (head xy, tail xy) and (size, brightness, heat, -). */
export function motesAt(t: number, A: Float32Array, B: Float32Array): void {
  const tilt = -0.35, squash = 0.72;
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  // mat2(cos, sin, -sin, cos) in GLSL is column-major: x' = c·x − s·y, y' = s·x + c·y
  const rot = (x: number, y: number): [number, number] => [ct * x - st * y, st * x + ct * y];
  for (let k = 0; k < MOTES; k += 1) {
    const life = 10 + 9 * hash2(k, 2.7);
    const tt = t / life + hash2(k, 5.1);
    const s = fract(tt), cyc = Math.floor(tt);
    const r0 = 0.3 + 0.48 * hash2(k, cyc + 0.3);
    const a0 = TAU * hash2(k, cyc + 0.9);
    const at = (ss: number) => {
      const rk = r0 + (0.115 - r0) * Math.pow(ss, 1.9);
      const ak = a0 - 4.5 * Math.pow(ss, 2.6) - 0.6 * ss;
      return rot(Math.cos(ak) * rk, Math.sin(ak) * squash * rk);
    };
    const head = at(s);
    const tail = at(Math.max(s - 0.004 - 0.009 * s * s, 0));
    const size = 0.0009 + 0.0013 * hash2(k, 8.3);
    const live = smooth(0, 0.18, s) * (1 - smooth(0.9, 1, s));
    const heat = s * s;
    A.set([head[0], head[1], tail[0], tail[1]], k * 4);
    B.set([size, live * (0.16 + 0.6 * heat), heat, 0], k * 4);
  }
}
