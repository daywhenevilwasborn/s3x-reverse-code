import { describe, expect, it } from 'vitest';
import type { DepthFrame } from './depth';
import { GRID, reliefOf, tileBoxes } from './depthGrid';

const frame = (mid: number, wallAt: number): DepthFrame => {
  const bins = new Array<number>(150).fill(100);
  const lo = 98.5,
    step = 0.02;
  bins[Math.round((wallAt - lo) / step)] = 1e6;
  return { at: 0, mid, step, lo, bins, lean: 0 };
};

describe('the depth map’s grid', () => {
  it('lays the shown moment in front, a wall at its price, nothing where there is no record', () => {
    const r = reliefOf([frame(100, 99.5), frame(100, 100.6)], 1)!;
    const col = (p: number) => Math.floor(((p - r.lo) / (r.hi - r.lo)) * GRID.cols);
    expect(r.frame[0]).toBe(1);
    expect(r.height[col(100.605)]).toBeGreaterThan(0.9);
    expect(r.height[col(99.505)]).toBeLessThan(0.2);
    expect(r.price[0]).toBeCloseTo(0.5, 6);
    const old = r.frame.indexOf(0);
    expect(old).toBeGreaterThan(1);
    expect(r.height[old * GRID.cols + col(99.505)]).toBeGreaterThan(0.9);
    expect(r.frame[GRID.rows - 1]).toBe(-1);
    expect(reliefOf([], 0)).toBeNull();
  });

  it('the tiles fill the box without holes or overlaps', () => {
    const boxes = tileBoxes(Array.from({ length: 40 }, (_, i) => ({ pair: `P${i}`, price: 1, chg24: 0, vol24: 1e9 / (i + 1) ** 2 })), 1500, 180);
    expect(boxes).toHaveLength(40);
    expect(boxes.reduce((a, b) => a + b.w * b.h, 0)).toBeCloseTo(10_000, 3);
    for (const b of boxes) expect(b.x + b.w <= 100.001 && b.y + b.h <= 100.001 && b.w > 0 && b.h > 0).toBe(true);
    const hit = boxes.some((a, i) => boxes.some((b, j) => j > i && a.x + a.w > b.x + 1e-6 && b.x + b.w > a.x + 1e-6 && a.y + a.h > b.y + 1e-6 && b.y + b.h > a.y + 1e-6));
    expect(hit).toBe(false);
  });
});
