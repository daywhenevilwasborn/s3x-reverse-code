import { join } from 'node:path';
import type { AppContext } from '@main/core/context';
import { core, noteCompute, put } from '@main/native/core';
import type { LayerData, LayerItem, OsintPoint } from '../contract';
import { getJson, isoOf, num, point } from '../feeds/common';
import { csvLine, orbitList } from '../feeds/lists';
import { splitAtDateLine } from '../feeds/sky';
import type { Box } from '../layers';
import { readStored, writeStored } from './files';

/** The list is made anew every two hours and asked for less often than that; an orbit stays good for days. */
const LIST_MS = 8 * 3_600_000;
const REST_MS = 10 * 60_000;
/** The source refuses a second reading of the same list (403), and shuts out who goes on asking. */
const REFUSED_MS = 2.2 * 3_600_000;
const MINUTE = 60_000;
const LEAST = 1000;

interface Flyer {
  name: string;
  norad: string;
  kind: string;
  /** minutes a lap */
  lap: number;
  since: string;
}
interface Sky {
  at: number;
  flyers: Flyer[];
}

const KINDS: [RegExp, string][] = [
  [/^STARLINK/, 'starlink'],
  [/^(?:ONEWEB|KUIPER|LEO-|QIANFAN|HULIANWANG|GUOWANG|IRIDIUM|GLOBALSTAR|ORBCOMM)/, 'network'],
  [/^(?:GPS|NAVSTAR|GSAT0|GALILEO|BEIDOU|QZS|NVS|IRNSS)|GLONASS/, 'navigation'],
  [/^(?:ISS|CSS)\b/, 'station'],
];
export const flyerKind = (name: string): string => KINDS.find(([re]) => re.test(name))?.[1] ?? 'satellite';

/** Everything that flies around the Earth and works. Its place is worked out here by the Rust core, every few seconds. */
export class SkyFeed {
  private sky: Sky | null = null;
  private opening: Promise<Sky> | null = null;
  /** not asked again before this moment, ms */
  private rest = 0;

  constructor(private readonly ctx: AppContext) {}

  async view(box: Box): Promise<LayerData> {
    const sky = await this.ready();
    const now = this.ctx.clock.now().getTime();
    const places = this.places(now, sky.flyers.length);
    const kinds: string[] = [];
    const cells: number[] = [];
    let all = 0;
    for (const [i, f] of sky.flyers.entries()) {
      const lon = places[i * 4]!;
      const lat = places[i * 4 + 1]!;
      if (Number.isNaN(lon)) continue;
      all++;
      if (lon < box[0] || lon > box[2] || lat < box[1] || lat > box[3]) continue;
      if (!kinds.includes(f.kind)) kinds.push(f.kind);
      cells.push(Math.round(lon * 1e3) / 1e3, Math.round(lat * 1e3) / 1e3, 1, i, kinds.indexOf(f.kind));
    }
    return { id: 'sats', at: new Date(sky.at).toISOString(), points: [], lines: [], partial: false, cells, kinds, total: cells.length / 5, all };
  }

  async item(ref: number, of: string): Promise<LayerItem | null> {
    const sky = await this.ready();
    const flyer = sky.flyers[ref];
    if (!flyer || new Date(sky.at).toISOString() !== of) return null;
    const p = this.one(sky, ref);
    return p && { point: p, path: this.path(sky, ref) };
  }

  /** The two manned stations, with the lap behind and ahead of them. */
  async stations(): Promise<Pick<LayerData, 'points' | 'lines'> & { partial?: boolean }> {
    let sky: Sky;
    try {
      sky = await this.ready();
    } catch (e) {
      const iss = await this.secondIss().catch(() => null);
      if (!iss) throw e;
      return { points: [iss], lines: [], partial: true };
    }
    const both = [['25544', 'ISS', '#f4f7fa'], ['48274', 'Tiangong', '#c9b27c']].flatMap(([norad, title, color]) => {
      const i = sky.flyers.findIndex((f) => f.norad === norad);
      const p = i < 0 ? null : this.one(sky, i);
      return p ? [{ p: { ...p, id: norad!, title: title!, weight: 1, url: norad === '25544' ? 'https://spotthestation.nasa.gov' : p.url }, line: { id: `${norad}-path`, title: title!, color: color!, parts: this.path(sky, i) } }] : [];
    });
    return { points: both.map((b) => b.p), lines: both.map((b) => b.line) };
  }

  /** Without the list of orbits a second open source still knows where the ISS is; the other one and the laps are missing. */
  private async secondIss(): Promise<OsintPoint | null> {
    const j = (await getJson(this.ctx, 'https://api.wheretheiss.at/v1/satellites/25544', 8000)) as { latitude?: number; longitude?: number; altitude?: number; velocity?: number; timestamp?: number };
    const facts: OsintPoint['facts'] = [];
    if (num(j.altitude)) facts.push(['orbit', `${Math.round(j.altitude!)} km`]);
    if (num(j.velocity)) facts.push(['speed', `${Math.round(j.velocity!)} km/h`]);
    return point({ id: '25544', lon: j.longitude, lat: j.latitude, title: 'ISS', kind: 'station', weight: 1, at: isoOf((j.timestamp ?? 0) * 1000), url: 'https://spotthestation.nasa.gov', facts });
  }

  private one(sky: Sky, i: number): OsintPoint | null {
    const f = sky.flyers[i]!;
    const now = this.ctx.clock.now();
    const [lon, lat, height, speed] = this.places(now.getTime(), sky.flyers.length).subarray(i * 4, i * 4 + 4) as unknown as [number, number, number, number];
    if (Number.isNaN(lon)) return null;
    const p = point({ id: `sat/${f.norad}`, lon, lat, title: f.name, kind: f.kind, weight: 0.4, at: now.toISOString(), url: `https://celestrak.org/satcat/table-satcat.php?CATNR=${f.norad}`, facts: [['orbit', `${Math.round(height)} km`], ['speed', `${Math.round(speed * 3600)} km/h`], ['lap', `${f.lap} min`], ['since', f.since]] });
    return p && { ...p, ref: i };
  }

  /** The way over the ground: half a lap back and one ahead; of a slow high one a day. */
  private path(sky: Sky, i: number): [number, number][][] {
    const x = core();
    const lap = Math.min(1440, sky.flyers[i]!.lap) * MINUTE;
    const steps = 180;
    if (!x?.sky_path) return [];
    const n = x.sky_path(i, this.ctx.clock.now().getTime() - lap / 2, (lap * 1.5) / steps, steps + 1);
    const out = new Float64Array(x.memory.buffer, x.out_ptr(), n * 2);
    return splitAtDateLine(Array.from({ length: n }, (_, k) => [Math.round(out[k * 2]! * 1e3) / 1e3, Math.round(out[k * 2 + 1]! * 1e3) / 1e3] as const));
  }

  private places(now: number, n: number): Float64Array {
    const x = core();
    if (!x?.sky_at) throw new Error('osint: the Rust core is not there');
    x.sky_at(now);
    return new Float64Array(x.memory.buffer, x.out_ptr(), n * 4).slice();
  }

  private async ready(): Promise<Sky> {
    const now = this.ctx.clock.now().getTime();
    if (this.sky) {
      if (now - this.sky.at > LIST_MS && now > this.rest) void this.read().catch(() => undefined);
      return this.sky;
    }
    this.opening ??= this.first(now).finally(() => (this.opening = null));
    return this.opening;
  }

  private async first(now: number): Promise<Sky> {
    const kept = await readStored(this.file());
    if (kept) return this.take(kept.bytes, kept.at);
    if (now < this.rest) throw new Error('celestrak.org is silent');
    return this.read();
  }

  private async read(): Promise<Sky> {
    const now = this.ctx.clock.now().getTime();
    this.rest = now + REST_MS;
    const text = await orbitList(this.ctx).catch((e: unknown) => {
      if (e instanceof Error && e.message.endsWith('HTTP 403')) this.rest = now + REFUSED_MS;
      throw e;
    });
    const sky = this.take(text, now);
    await writeStored(this.file(), text, now).catch((e: unknown) => this.ctx.log.warn('osint: orbits not kept', e));
    return sky;
  }

  private file(): string {
    return join(this.ctx.paths.dataDir, 'osint', 'orbits.csv');
  }

  private take(text: Uint8Array, at: number): Sky {
    const [first, ...rows] = new TextDecoder().decode(text).split(/\r?\n/);
    const head = csvLine(first ?? '');
    const col = (name: string) => head.indexOf(name);
    const [name, id, epoch, laps, norad] = [col('OBJECT_NAME'), col('OBJECT_ID'), col('EPOCH'), col('MEAN_MOTION'), col('NORAD_CAT_ID')];
    const numbers = ['MEAN_MOTION', 'ECCENTRICITY', 'INCLINATION', 'RA_OF_ASC_NODE', 'ARG_OF_PERICENTER', 'MEAN_ANOMALY', 'BSTAR'].map(col);
    const flyers: Flyer[] = [];
    const orbits: number[] = [];
    for (const row of rows) {
      if (!row) continue;
      const f = csvLine(row);
      const motion = num(f[laps]);
      const when = Date.parse(`${f[epoch]}Z`);
      if (!motion || Number.isNaN(when)) continue;
      flyers.push({ name: f[name]!, norad: f[norad]!, kind: flyerKind(f[name]!), lap: Math.round(1440 / motion), since: (f[id] ?? '').slice(0, 4) });
      orbits.push(when, ...numbers.map((k) => num(f[k]) ?? Number.NaN));
    }
    if (flyers.length < LEAST) throw new Error('celestrak.org: the list is too short');
    const x = core();
    noteCompute('osint', !!x?.sky_load);
    if (!x?.sky_load) throw new Error('osint: the Rust core is not there');
    x.sky_load(put(x, orbits), flyers.length);
    this.sky = { at, flyers };
    return this.sky;
  }
}
