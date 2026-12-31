import type { AppContext } from '@main/core/context';
import { readCapped } from '@main/web/body';
import type { Tile, TileKind } from './contract';
import { TILE_DEPTH } from './layers';

/**
 * The pictures the map is made of. The window may not reach the internet (its policy), so the map asks here, and here
 * only known addresses are opened. Nothing is written to the disk: the last tiles stay in memory while REVERSE runs.
 */
export const UA = 'S3X-REVERSE/0.1 (desktop app)';

const KEEP: Record<TileKind, number> = { street: 500, day: 350, night: 150, relief: 200, radar: 120 };
const TILE_BYTES = 3_000_000;
/** the address of the street tiles carries the date of the build and old builds go away: asked again twice a day */
const ADDRESS_MS = 12 * 3_600_000;
/** a new radar picture comes every ten minutes */
const RADAR_MS = 5 * 60_000;

type Deps = Pick<AppContext, 'http' | 'clock'>;

export class MapTiles {
  private readonly kept = new Map<TileKind, Map<string, Tile>>();
  private readonly waiting = new Map<string, Promise<Tile | null>>();
  private readonly letters = new Map<string, Tile>();
  private street: { at: number; address: Promise<string | null> } | null = null;
  private radar: { at: number; address: Promise<string | null> } | null = null;

  constructor(private readonly deps: Deps) {}

  /** One tile, or null when there is none (outside the world, or the source said no). */
  async tile(kind: TileKind, z: number, x: number, y: number): Promise<Tile | null> {
    const n = 2 ** z;
    if (z > TILE_DEPTH[kind] || x >= n || y >= n) return null;
    const base = await this.address(kind);
    if (!base) return null;
    const url = base.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
    const store = this.kept.get(kind) ?? new Map<string, Tile>();
    this.kept.set(kind, store);
    const hit = store.get(url);
    if (hit) {
      store.delete(url);
      store.set(url, hit);
      return hit;
    }
    const got = await this.once(url);
    if (got) {
      store.set(url, got);
      while (store.size > KEEP[kind]) store.delete(store.keys().next().value!);
    }
    return got;
  }

  async glyphs(font: string, range: string): Promise<Tile | null> {
    const url = `https://tiles.openfreemap.org/fonts/${encodeURIComponent(font)}/${range}.pbf`;
    const hit = this.letters.get(url);
    if (hit) return hit;
    const got = await this.once(url);
    if (got) this.letters.set(url, got);
    return got;
  }

  /** Two askers of one address wait for the same answer. */
  private once(url: string): Promise<Tile | null> {
    const busy = this.waiting.get(url);
    if (busy) return busy;
    const job = this.fetch(url).finally(() => this.waiting.delete(url));
    this.waiting.set(url, job);
    return job;
  }

  private async fetch(url: string): Promise<Tile | null> {
    try {
      const res = await this.deps.http(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) return null;
      const { bytes, cut } = await readCapped(res, TILE_BYTES);
      if (cut) return null;
      return { data: Buffer.from(bytes).toString('base64'), type: res.headers.get('content-type') ?? 'application/octet-stream' };
    } catch {
      return null;
    }
  }

  private address(kind: TileKind): Promise<string | null> {
    const now = this.deps.clock.now().getTime();
    if (kind === 'day') return Promise.resolve('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg');
    if (kind === 'night') return Promise.resolve('https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png');
    if (kind === 'relief') return Promise.resolve('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png');
    if (kind === 'street') {
      if (!this.street || now - this.street.at > ADDRESS_MS) this.street = { at: now, address: this.streetAddress() };
      return this.street.address;
    }
    if (!this.radar || now - this.radar.at > RADAR_MS) this.radar = { at: now, address: this.radarAddress() };
    return this.radar.address;
  }

  private async streetAddress(): Promise<string | null> {
    const j = (await this.json('https://tiles.openfreemap.org/planet')) as { tiles?: string[] } | null;
    const address = j?.tiles?.[0];
    if (address?.startsWith('https://tiles.openfreemap.org/')) return address;
    this.street = null; // not kept: the next tile asks again
    return null;
  }

  private async radarAddress(): Promise<string | null> {
    const j = (await this.json('https://api.rainviewer.com/public/weather-maps.json')) as { host?: string; radar?: { past?: { path: string }[] } } | null;
    const path = j?.radar?.past?.at(-1)?.path;
    if (j?.host === 'https://tilecache.rainviewer.com' && path) return `${j.host}${path}/256/{z}/{x}/{y}/2/1_1.png`;
    this.radar = null;
    return null;
  }

  private async json(url: string): Promise<unknown> {
    try {
      const res = await this.deps.http(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }
}
