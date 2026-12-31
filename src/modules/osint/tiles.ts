import { createHash } from 'node:crypto';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppContext } from '@main/core/context';
import { readCapped } from '@main/web/body';
import type { Tile, TileKind } from './contract';
import { UA } from './feeds/common';
import { TILE_DEPTH } from './layers';
import { readStored, writeStored } from './world/files';
import { lightStreet, STREET_SPEC } from './world/street';

/**
 * The pictures the map is made of. The window may not reach the internet (its policy), so the map asks here, and here
 * only known addresses are opened. A tile that was seen once stands on the disk: the same place opens at once the next
 * time, also without the network. The rain is never kept: it is another one in ten minutes.
 */
const KEEP: Record<TileKind, number> = { street: 700, day: 350, night: 150, relief: 200, radar: 120 };
const TILE_BYTES = 5_000_000;
const DAY_MS = 86_400_000;
/** the address of the street tiles carries the date of the build and old builds go away: asked again twice a day */
const ADDRESS_MS = 12 * 3_600_000;
/** a new radar picture comes every ten minutes */
const RADAR_MS = 5 * 60_000;
/** A street tile older than this is asked again; the pictures from orbit and the heights do not change. */
const OLD_MS: Record<TileKind, number> = { street: 45 * DAY_MS, day: Infinity, night: Infinity, relief: Infinity, radar: 0 };
const TYPES: Record<TileKind, string> = { street: 'application/x-protobuf', day: 'image/jpeg', night: 'image/png', relief: 'image/png', radar: 'image/png' };
/** the tiles on the disk may take this much; past it the oldest go until a fifth is free */
export const DISK_MAX = 400_000_000;
const TIDY_MS = 60_000;

type Deps = Pick<AppContext, 'http' | 'clock' | 'paths' | 'log'>;

export class MapTiles {
  private readonly kept = new Map<TileKind, Map<string, Tile>>();
  private readonly waiting = new Map<string, Promise<Tile | null>>();
  private readonly letters = new Map<string, Tile>();
  private readonly folder: string;
  private street: { at: number; address: Promise<string | null> } | null = null;
  private radar: { at: number; address: Promise<string | null> } | null = null;
  private tidied = false;

  constructor(private readonly deps: Deps) {
    this.folder = join(deps.paths.dataDir, 'osint', 'tiles');
  }

  /** One tile, or null when there is none (outside the world, or the source said no). */
  async tile(kind: TileKind, z: number, x: number, y: number): Promise<Tile | null> {
    const n = 2 ** z;
    if (z > TILE_DEPTH[kind] || x >= n || y >= n) return null;
    const key = kind === 'radar' ? ((await this.address('radar')) ?? '') + `${z}/${x}/${y}` : `${z}/${x}-${y}`;
    const store = this.kept.get(kind) ?? new Map<string, Tile>();
    this.kept.set(kind, store);
    const hit = store.get(key);
    if (hit) {
      store.delete(key);
      store.set(key, hit);
      return hit;
    }
    const got = await this.once(`${kind} ${key}`, () => this.find(kind, z, x, y));
    if (got) {
      store.set(key, got);
      while (store.size > KEEP[kind]) store.delete(store.keys().next().value!);
    }
    return got;
  }

  async glyphs(font: string, range: string): Promise<Tile | null> {
    const key = `${font}/${range}`;
    const hit = this.letters.get(key);
    if (hit) return hit;
    const got = await this.once(key, async () => {
      const path = join(this.folder, 'letters', font.replace(/ /g, '-'), range);
      const type = 'application/x-protobuf';
      const kept = await readStored(path);
      if (kept) return { data: kept.bytes.toString('base64'), type };
      const bytes = await this.fetch(`https://tiles.openfreemap.org/fonts/${encodeURIComponent(font)}/${range}.pbf`);
      if (bytes) this.write(path, bytes);
      return bytes && { data: Buffer.from(bytes).toString('base64'), type };
    });
    if (got) this.letters.set(key, got);
    return got;
  }

  /** Two askers of one tile wait for the same answer. */
  private once(key: string, job: () => Promise<Tile | null>): Promise<Tile | null> {
    const busy = this.waiting.get(key);
    if (busy) return busy;
    const run = job().finally(() => this.waiting.delete(key));
    this.waiting.set(key, run);
    return run;
  }

  /** From the disk, else from the source; an old tile is better than none. */
  private async find(kind: TileKind, z: number, x: number, y: number): Promise<Tile | null> {
    const tile = (bytes: Uint8Array): Tile => ({ data: Buffer.from(bytes).toString('base64'), type: TYPES[kind] });
    const path = join(this.folder, kind === 'street' ? `street-${LIGHT}` : kind, String(z), `${x}-${y}`);
    const kept = kind === 'radar' ? null : await readStored(path);
    if (kept && this.deps.clock.now().getTime() - kept.at < OLD_MS[kind]) return tile(kept.bytes);
    const base = await this.address(kind);
    const raw = base && (await this.fetch(base.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))));
    if (!raw) return kept && tile(kept.bytes);
    const bytes = kind === 'street' ? lightStreet(raw) : raw;
    if (kind !== 'radar') this.write(path, bytes);
    return tile(bytes);
  }

  private write(path: string, bytes: Uint8Array): void {
    void writeStored(path, bytes, this.deps.clock.now().getTime()).catch(() => undefined);
    if (this.tidied) return;
    this.tidied = true;
    setTimeout(() => void this.tidy().catch((e: unknown) => this.deps.log.warn('osint: tiles not tidied', e)), TIDY_MS).unref();
  }

  /** Keeps the tiles on the disk within their limit: the oldest go first. */
  async tidy(most = DISK_MAX): Promise<void> {
    const files: { path: string; size: number; at: number }[] = [];
    for (const entry of await readdir(this.folder, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      const info = await stat(path).catch(() => null);
      if (info) files.push({ path, size: info.size, at: info.mtimeMs });
    }
    let size = files.reduce((n, f) => n + f.size, 0);
    if (size <= most) return;
    files.sort((a, b) => a.at - b.at);
    for (const f of files) {
      if (size <= most * 0.8) break;
      await rm(f.path, { force: true });
      size -= f.size;
    }
  }

  private async fetch(url: string): Promise<Uint8Array | null> {
    try {
      const res = await this.deps.http(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) return null;
      const { bytes, cut } = await readCapped(res, TILE_BYTES);
      return cut ? null : bytes;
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

/** Light tiles cut by another list of properties are other tiles: they stand in a folder of their own. */
const LIGHT = createHash('sha256').update(STREET_SPEC).digest('hex').slice(0, 8);
