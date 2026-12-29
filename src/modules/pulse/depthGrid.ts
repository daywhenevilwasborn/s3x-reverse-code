import type { DepthFrame, DepthTile } from './depth';

/** The landscape's cells: columns are prices (low on the left), rows are time (row 0 = the shown moment, in front). */
export const GRID = { cols: 110, rows: 120, range: 0.013 } as const;

export interface Relief {
  /** 0…1.25 per cell, row by row */
  height: Float32Array;
  /** the price's column (0…1) in each row, NaN where the price was outside the shown range */
  price: Float32Array;
  /** which record each row shows, −1 = none yet */
  frame: Int16Array;
  lo: number;
  hi: number;
}

/**
 * The records up to `cursor` laid on the grid around the price of that moment. With few records a record takes several
 * rows, so the map is whole from its first minutes; height is the root of the money, measured by the 99.7th percentile
 * (one giant order would flatten everything else).
 */
export function reliefOf(frames: readonly DepthFrame[], cursor: number): Relief | null {
  const now = frames[cursor];
  if (!now) return null;
  const { cols, rows, range } = GRID;
  const lo = now.mid * (1 - range),
    hi = now.mid * (1 + range);
  const span = Math.min(rows, Math.max(20, frames.length));
  const height = new Float32Array(cols * rows);
  const price = new Float32Array(rows).fill(NaN);
  const frame = new Int16Array(rows).fill(-1);
  const cell = (hi - lo) / cols;
  const seen: number[] = [];
  for (let r = 0; r < rows; r += 1) {
    const k = cursor - Math.floor((r * span) / rows);
    const f = frames[k];
    if (!f) break;
    frame[r] = k;
    const at = (f.mid - lo) / (hi - lo);
    if (at >= 0 && at <= 1) price[r] = at;
    // money is spread over the cells its step covers
    for (let i = 0; i < f.bins.length; i += 1) {
      const usd = f.bins[i]!;
      if (!usd) continue;
      const a = (f.lo + i * f.step - lo) / cell,
        b = a + f.step / cell;
      for (let c = Math.max(0, Math.floor(a)); c < Math.min(cols, Math.ceil(b)); c += 1) {
        const part = (Math.min(b, c + 1) - Math.max(a, c)) / (b - a);
        if (part > 0) height[r * cols + c]! += usd * part;
      }
    }
  }
  for (const v of height) if (v > 0) seen.push(v);
  seen.sort((x, y) => x - y);
  const top = seen[Math.floor(seen.length * 0.997)] || 1;
  for (let i = 0; i < height.length; i += 1) height[i] = Math.min(1.25, Math.sqrt(height[i]! / top));
  return { height, price, frame, lo, hi };
}

export interface TileBox extends DepthTile {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Tiles in a box of width×height (squarified treemap), in % of the box. Area is the root of the day's volume. */
export function tileBoxes(tiles: readonly DepthTile[], width: number, height: number): TileBox[] {
  const raw = [...tiles].sort((a, b) => b.vol24 - a.vol24).map((t) => ({ t, a: Math.sqrt(Math.max(1, t.vol24)) }));
  // the smallest coin still gets a tile its name fits in
  const least = raw.reduce((s, i) => s + i.a, 0) * 0.011;
  const items = raw.map((i) => ({ t: i.t, a: Math.max(i.a, least) }));
  const sum = items.reduce((s, i) => s + i.a, 0);
  const k = (width * height) / sum;
  const out: TileBox[] = [];
  let x = 0,
    y = 0,
    w = width,
    h = height,
    i = 0;
  while (i < items.length) {
    const side = Math.min(w, h);
    const row: typeof items = [];
    let area = 0,
      worst = Infinity;
    while (i + row.length < items.length) {
      const next = items[i + row.length]!;
      const total = area + next.a * k;
      const deep = total / side;
      const bad = Math.max(...[...row, next].map((r) => Math.max(deep / ((r.a * k) / deep), (r.a * k) / deep / deep)));
      if (row.length && bad > worst) break;
      row.push(next);
      area = total;
      worst = bad;
    }
    const deep = area / side;
    let along = 0;
    for (const r of row) {
      const len = (r.a * k) / deep;
      const b = w >= h ? { x, y: y + along, w: deep, h: len } : { x: x + along, y, w: len, h: deep };
      out.push({ ...r.t, x: (b.x / width) * 100, y: (b.y / height) * 100, w: (b.w / width) * 100, h: (b.h / height) * 100 });
      along += len;
    }
    if (w >= h) {
      x += deep;
      w -= deep;
    } else {
      y += deep;
      h -= deep;
    }
    i += row.length;
  }
  return out;
}
