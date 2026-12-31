import type { Box } from '../layers';
import type { Columns, Field, Marks } from './field';

/** The twin of native/s3x-core/src/geo.rs: the same marks, for a computer where the core does not load. */
const SIDE = 4_294_967_296;
const LAT_MAX = 85.0511287798066;

function project(lon: number, lat: number): [number, number] {
  const s = Math.sin((Math.max(-LAT_MAX, Math.min(LAT_MAX, lat)) * Math.PI) / 180);
  const fit = (v: number) => Math.max(0, Math.min(SIDE - 1, Math.floor(v * SIDE)));
  return [fit((lon + 180) / 360), fit(0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI))];
}
const unproject = (x: number, y: number): [number, number] => [(x / SIDE) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / SIDE))) * 180) / Math.PI];

const WATTS: Record<string, number> = { GW: 1e3, MW: 1, KW: 1e-3, W: 1e-6 };
function amount(field: string, watts = false): number {
  const m = /^([\d.,]+)\s*(?:(GW|MW|kW|W)(?!h))?/i.exec(field);
  const n = m ? Number(m[1]!.replace(',', '.')) : Number.NaN;
  if (!Number.isFinite(n)) return 0;
  return Math.fround(watts ? n * (WATTS[(m![2] ?? '').toUpperCase()] ?? 0) : n);
}
const number = (field: string | undefined): number => (field?.trim() ? Number(field) : Number.NaN);

interface Place {
  x: number;
  y: number;
  weight: number;
  at: number;
}

/** which of equal places stands for them */
const lot = (p: Place): number => Math.imul(p.at, 2_654_435_761) >>> 0;

export class TwinField implements Field {
  private places: Place[] = [];
  constructor(private readonly cols: Columns) {}

  feed(text: Uint8Array, base: number): void {
    const decoder = new TextDecoder();
    for (let from = 0; from < text.length; ) {
      const nl = text.indexOf(10, from);
      const end = nl < 0 ? text.length : nl;
      const f = decoder.decode(text.subarray(from, end)).split('|');
      const lat = number(f[this.cols.lat]);
      const lon = number(f[this.cols.lon]);
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        const [x, y] = project(lon, lat);
        this.places.push({ x, y, weight: this.cols.weight < 0 ? 0 : amount(f[this.cols.weight] ?? '', this.cols.watts), at: base + from });
      }
      from = end + 1;
    }
  }

  end(): number {
    return this.places.length;
  }

  view(box: Box, level: number | null): Marks {
    const [x0, y0] = project(box[0], box[3]);
    const [x1, y1] = project(box[2], box[1]);
    const there = this.places.filter((p) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1);
    const size = 2 ** (32 - Math.min(31, level ?? 31));
    const squares = new Map<string, { n: number; best: Place }>();
    for (const [i, p] of there.entries()) {
      const key = level === null ? String(i) : `${Math.floor(p.x / size)} ${Math.floor(p.y / size)}`;
      const s = squares.get(key);
      if (!s) squares.set(key, { n: 1, best: p });
      else {
        s.n++;
        if (p.weight > s.best.weight || (p.weight === s.best.weight && lot(p) > lot(s.best))) s.best = p;
      }
    }
    const marks = [...squares.values()].flatMap((s) => [...unproject(s.best.x, s.best.y), s.n, s.best.at, s.best.weight]);
    return { total: there.length, marks: Float64Array.from(marks) };
  }

  drop(): void {
    this.places = [];
  }
}
