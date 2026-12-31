import { core, noteCompute, putBytes, type CoreExports } from '@main/native/core';
import type { Box } from '../layers';
import { TwinField } from './twin';

/**
 * A list of hundreds of thousands of places, and what of it a view shows. The work is done by the Rust core
 * (native/s3x-core/src/geo.rs); without it the twin in TypeScript gives the same marks, only slower.
 */
export interface Marks {
  /** how many places stand in the view */
  total: number;
  /** `STRIDE` numbers a mark: longitude, latitude, how many places it stands for, where the line of the weightiest starts, its weight */
  marks: Float64Array;
}
export const STRIDE = 5;

/** which field of a line holds what; weight -1 = the places are all alike */
export interface Columns {
  lat: number;
  lon: number;
  weight: number;
  /** the weight is a power with its unit («25 MW»); a bare number is then worth nothing */
  watts?: boolean;
}

export interface Field {
  /** whole lines, which start `base` bytes into the text */
  feed(text: Uint8Array, base: number): void;
  /** all lines are in; gives the number of places */
  end(): number;
  /** one mark for a square of `level` (the world is 2^level squares wide), or every place by itself when `level` is null */
  view(box: Box, level: number | null): Marks;
  drop(): void;
}

type GeoCore = CoreExports & Required<Pick<CoreExports, 'geo_begin' | 'geo_feed' | 'geo_end' | 'geo_drop' | 'geo_view'>>;

class CoreField implements Field {
  constructor(
    private readonly x: GeoCore,
    private readonly slot: number,
    cols: Columns,
  ) {
    x.geo_begin(slot, cols.lat, cols.lon, cols.weight, cols.watts ? 1 : 0);
  }
  feed(text: Uint8Array, base: number): void {
    const [p, n] = putBytes(this.x, text);
    this.x.geo_feed(this.slot, p, n, text.length, base);
  }
  end(): number {
    return this.x.geo_end(this.slot);
  }
  view(box: Box, level: number | null): Marks {
    const n = this.x.geo_view(this.slot, box[0], box[1], box[2], box[3], level ?? 31, level === null ? 1 : 0);
    const out = new Float64Array(this.x.memory.buffer, this.x.out_ptr(), 1 + n * STRIDE).slice();
    return { total: out[0]!, marks: out.subarray(1) };
  }
  drop(): void {
    this.x.geo_drop(this.slot);
  }
}

/** A new list in this slot of the core (0–31; each list has two of its own). */
export function openField(slot: number, cols: Columns): Field {
  const x = core();
  noteCompute('osint', !!x?.geo_view);
  return x?.geo_view ? new CoreField(x as GeoCore, slot, cols) : new TwinField(cols);
}
