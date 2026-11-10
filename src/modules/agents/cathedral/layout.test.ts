import { describe, expect, it } from 'vitest';
import { DEPARTMENTS } from '../contract';
import { ARMILLARY_R, DAIS_R, LOOP, stationXZ } from './layout';

describe('cathedral layout', () => {
  const others = DEPARTMENTS.filter((d) => d !== 'core');

  it('gives every department a station, and no two daises overlap', () => {
    for (let i = 0; i < others.length; i++) {
      for (let j = i + 1; j < others.length; j++) {
        const [ax, az] = stationXZ(others[i]!);
        const [bx, bz] = stationXZ(others[j]!);
        expect(Math.hypot(ax - bx, az - bz), `${others[i]} vs ${others[j]}`).toBeGreaterThan(DAIS_R * 2 + 1);
      }
    }
  });

  it('keeps every station clear of the armillary in the middle', () => {
    for (const d of others) {
      const [x, z] = stationXZ(d);
      expect(Math.hypot(x, z), d).toBeGreaterThan(ARMILLARY_R + DAIS_R);
    }
  });

  it('leaves the line of sight from the viewer to the armillary free', () => {
    // the viewer looks from +z: no station of the loop may stand in front of the armillary inside its width
    for (const d of LOOP) {
      const [x, z] = stationXZ(d);
      expect(z > 0 && Math.abs(x) < ARMILLARY_R + DAIS_R, d).toBe(false);
    }
  });
});

describe('walking in the cathedral', () => {
  it('pushes a walker out of the armillary and out of a pier', async () => {
    const { resolveMove, PIER_X } = await import('./layout');
    const [x, z] = resolveMove(1, 1);
    expect(Math.hypot(x, z)).toBeGreaterThanOrEqual(7.9);
    const [px, pz] = resolveMove(PIER_X - 3, 0.2);
    expect(Math.hypot(px - PIER_X, pz)).toBeGreaterThanOrEqual(2.7 + 0.45 - 1e-9);
  });

  it('keeps a walker inside the nave and lets a free spot be', async () => {
    const { resolveMove, BOUNDS } = await import('./layout');
    const [x, z] = resolveMove(500, 500);
    expect(Math.abs(x)).toBeLessThanOrEqual(BOUNDS.x);
    expect(z).toBeLessThanOrEqual(BOUNDS.z1);
    expect(resolveMove(0, 20)).toEqual([0, 20]);
  });

  it('steps up onto a station and down to the floor elsewhere', async () => {
    const { floorAt } = await import('./layout');
    const [gx, gz] = stationXZ('guard');
    expect(floorAt(gx, gz)).toBe(0.5);
    expect(floorAt(0, 20)).toBe(0);
  });
});
