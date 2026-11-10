import { DEPARTMENTS, type Department } from '../contract';

/** The loop of the office, in the order work flows: research → … → analytics. */
export const LOOP: Department[] = ['research', 'content', 'creative', 'build', 'clients', 'analytics'];

/** Radius of a station's dais and of the armillary's outer inlay ring, in floor units. */
export const DAIS_R = 5.5;
export const ARMILLARY_R = 12.6;

/**
 * Where each department's station stands on the cathedral floor (x, z); the viewer looks from +z.
 * The Staff (core) is the armillary in the middle; the loop is an arc over the back and the sides, so nothing stands
 * between the viewer and the armillary; the perimeter (both mailings and the guard) is the front row.
 * A department added to the contract but not placed here gets its own spot on the front row instead of overlapping.
 */
export function stationXZ(dep: Department): [number, number] {
  if (dep === 'core') return [0, 0];
  if (dep === 'guard') return [0, 38];
  if (dep === 'mail-us') return [-27, 36];
  if (dep === 'mail-pl') return [27, 36];
  const i = LOOP.indexOf(dep);
  if (i < 0) {
    const extra = DEPARTMENTS.filter((d) => !['core', 'guard', 'mail-us', 'mail-pl', ...LOOP].includes(d)).indexOf(dep);
    return [-40 + extra * 13, 50];
  }
  const a = ((155 + i * 46) * Math.PI) / 180;
  return [Math.cos(a) * 29, Math.sin(a) * 20 - 2];
}

// ---------- the furniture of the nave, shared by the scene and the walking rules ----------

export const PIER_X = 44;
export const PIER_Z = [-48, -32, -16, 0, 16, 32, 48];
export const TREES: Array<[number, number]> = [
  [-36, 47],
  [36, 47],
  [-34, -47],
  [34, -47],
];
export const STATUES: Array<[number, number]> = [
  [-22, -42],
  [22, -42],
];
/** archive racks along both aisles: centre x, centre z (each 11 long along z, 1.8 deep) */
export const RACKS: Array<[number, number]> = [-1, 1].flatMap((sx) => [-24, -8, 8, 24].map((z): [number, number] => [sx * 37.8, z]));
export const RACK_LEN = 11;
export const RACK_DEPTH = 1.8;
/** the raised choir in front of the rose window */
export const CHOIR = { x0: -18, x1: 18, z0: -60, z1: -51 };
/** tall candle stands round the armillary */
export const CANDLES: Array<[number, number]> = Array.from({ length: 8 }, (_, i) => {
  const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
  return [Math.cos(a) * 10.6, Math.sin(a) * 10.6];
});
/** where a walker may be at all: inside the piers, between the choir and the front */
export const BOUNDS = { x: PIER_X - 3, z0: -50, z1: 58 };

type Circle = [number, number, number];
const CIRCLES: Circle[] = [
  [0, 0, 7.9],
  ...PIER_Z.flatMap((z): Circle[] => [
    [-PIER_X, z, 2.7],
    [PIER_X, z, 2.7],
  ]),
  ...TREES.map(([x, z]): Circle => [x, z, 3.4]),
  ...STATUES.map(([x, z]): Circle => [x, z, 3.2]),
  ...CANDLES.map(([x, z]): Circle => [x, z, 0.45]),
];
const RECTS: Array<{ x0: number; x1: number; z0: number; z1: number }> = [
  ...RACKS.map(([x, z]) => ({ x0: x - RACK_DEPTH / 2, x1: x + RACK_DEPTH / 2, z0: z - RACK_LEN / 2, z1: z + RACK_LEN / 2 })),
  CHOIR,
];

/**
 * Moves a walker of radius r to the nearest free spot: out of piers, trees, statues, the armillary, racks and the
 * choir, and back inside the nave. Pure, so the walking rules are tested without a screen.
 */
export function resolveMove(x: number, z: number, r = 0.45): [number, number] {
  let px = Math.min(BOUNDS.x, Math.max(-BOUNDS.x, x));
  let pz = Math.min(BOUNDS.z1, Math.max(BOUNDS.z0, z));
  for (let pass = 0; pass < 3; pass++) {
    for (const [cx, cz, cr] of CIRCLES) {
      const dx = px - cx;
      const dz = pz - cz;
      const d = Math.hypot(dx, dz);
      const min = cr + r;
      if (d < min) {
        const k = d > 1e-6 ? min / d : 1;
        px = cx + (d > 1e-6 ? dx * k : min);
        pz = cz + (d > 1e-6 ? dz * k : 0);
      }
    }
    for (const b of RECTS) {
      if (px > b.x0 - r && px < b.x1 + r && pz > b.z0 - r && pz < b.z1 + r) {
        const pushes = [b.x0 - r - px, b.x1 + r - px, b.z0 - r - pz, b.z1 + r - pz];
        const i = pushes.reduce((best, v, k) => (Math.abs(v) < Math.abs(pushes[best]!) ? k : best), 0);
        if (i < 2) px += pushes[i]!;
        else pz += pushes[i]!;
      }
    }
  }
  return [px, pz];
}

/** Height of the floor under a walker: the daises of the stations are a step up. */
export function floorAt(x: number, z: number): number {
  for (const d of DEPARTMENTS) {
    if (d === 'core') continue;
    const [sx, sz] = stationXZ(d);
    if (Math.hypot(x - sx, z - sz) < DAIS_R - 0.2) return 0.5;
  }
  return 0;
}
