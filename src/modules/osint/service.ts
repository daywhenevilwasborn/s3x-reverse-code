import { join } from 'node:path';
import { cityPoint } from '@modules/finder/api';
import { leadsService } from '@modules/leads/api';
import { collectSky, worldLive } from '@modules/pulse/api';
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import { DeskError } from '@shared/ipc';
import type { CaseRow, LayerData, LayerItem, LayerState, NowItem, OsintPoint } from './contract';
import { point, points, Throttled, type Found } from './feeds/common';
import { disasters, quakes } from './feeds/earth';
import { cables, outages } from './feeds/net';
import { unrest } from './feeds/news';
import { roadCameras } from './feeds/roads';
import { airNear, airWorld, military, ships } from './feeds/sky';
import { Links } from './links';
import { askBox, layerDef, LAYERS, type Box, type LayerDef, type LayerId } from './layers';
import { readStored, writeStored } from './world/files';
import { isList, WorldLists } from './world/service';
import { SkyFeed } from './world/sky';

/** Views of the sky that stay in memory: going back to a place asks nothing. */
const VIEWS_KEEP = 60;
/** After a source failed it is left alone for this long, or an open map would knock on it every few seconds. */
const REST_MS = 45_000;
/** … and for this long when it said «too many requests». */
const THROTTLED_MS = 30 * 60_000;
/** The live sky is asked for a view no wider than this, degrees; a wider one is drawn from the last world snapshot. */
const AIR_VIEW = 9;
/** The layers «Сейчас» is made of, and how many lines each may take. */
const NOW_LAYERS: [LayerId, number][] = [
  ['disasters', 6],
  ['quakes', 4],
  ['outages', 4],
  ['unrest', 5],
];
const NOW_MAX = 16;
const HOUR = 3_600_000;
/** An answer that lives this long (seconds) is kept on the disk too, and the old one is shown while the new is asked. */
const LONG_LIFE = 900;
/** An answer without one of its sources is asked again after this long (seconds), not after its whole life. */
const PARTIAL_LIFE = 900;
/** … but what happened in the world the day before yesterday is not shown even for a moment */
const NEWS_MS = 24 * HOUR;
const WHOLE: Box = [-180, -85, 180, 85];
/** The form of a kept answer. One kept by an older REVERSE lacks what the marks have learned since, so it is read anew. */
const FORM = 3;

const wordsOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 200);
/** A silent source is no fault of ours: the screen is told so, and no stack goes to the log. */
const silent = (e: unknown): DeskError => new DeskError('UNAVAILABLE', wordsOf(e));

interface Kept {
  at: number;
  data: LayerData;
}

export class LayerService {
  private readonly kept = new Map<LayerId, Map<string, Kept>>();
  private readonly waiting = new Map<string, Promise<LayerData>>();
  private readonly failed = new Map<string, { at: number; error: Error }>();
  private readonly known = new Map<LayerId, LayerState>();
  private readonly world: WorldLists;
  private readonly sky: SkyFeed;
  readonly links: Links;

  constructor(
    private readonly ctx: AppContext,
    private readonly cases: () => CaseRow[],
  ) {
    this.world = new WorldLists(ctx);
    this.sky = new SkyFeed(ctx);
    this.links = new Links(ctx);
  }

  states(): LayerState[] {
    return LAYERS.map((l) => this.known.get(l.id) ?? { id: l.id, count: null, at: null, error: null });
  }

  /** A layer's points: fresh ones from memory, else from the source; when the source is silent, the last ones it gave. */
  async layer(id: LayerId, view?: Box, zoom = 0): Promise<LayerData> {
    const def = layerDef(id);
    if (def.scope === 'field') return this.field(id, view ?? WHOLE, zoom);
    const asked = this.asked(def, view);
    const key = asked.box?.join(',') ?? '';
    const store = this.kept.get(id) ?? new Map<string, Kept>();
    this.kept.set(id, store);
    const hit = store.get(key) ?? (await this.stored(def));
    if (hit && !store.has(key)) store.set(key, hit);
    const now = this.ctx.clock.now().getTime();
    // the dossiers lie in our own base: a new one is on the map at once
    if (hit && id !== 'cases' && now - hit.at < (hit.data.partial ? Math.min(def.ttl, PARTIAL_LIFE) : def.ttl) * 1000) return hit.data;
    const wait = `${id} ${key}`;
    const rest = this.failed.get(wait);
    if (rest && now - rest.at < (rest.error instanceof Throttled ? THROTTLED_MS : REST_MS)) {
      if (hit) return hit.data;
      throw silent(rest.error);
    }
    const busy = this.waiting.get(wait);
    if (busy) return busy;
    const job = this.read(def, asked.box)
      .then((found): LayerData => {
        const data = { id, at: nowIso(this.ctx.clock), points: found.points, lines: found.lines ?? [], partial: (found.partial ?? false) || !asked.whole };
        store.delete(key);
        store.set(key, { at: this.ctx.clock.now().getTime(), data });
        void this.store(def, data);
        while (store.size > VIEWS_KEEP) store.delete(store.keys().next().value!);
        this.failed.delete(wait);
        this.known.set(id, { id, count: data.lines.length || data.points.length, at: data.at, error: null });
        return data;
      })
      .catch((e: unknown) => {
        const error = e instanceof Error ? e : new Error(String(e));
        this.failed.set(wait, { at: this.ctx.clock.now().getTime(), error });
        this.fell(id, error);
        if (hit) return hit.data;
        throw silent(error);
      })
      .finally(() => this.waiting.delete(wait));
    this.waiting.set(wait, job);
    // what was known yesterday is on the map at once; the new answer takes its place when it comes
    if (hit && def.ttl >= LONG_LIFE) return { ...hit.data, stale: true };
    return job;
  }

  /** One mark of a `field` layer, with all that is known of it. */
  item(id: LayerId, ref: number, of: string): Promise<LayerItem | null> {
    if (id === 'sats') return this.sky.item(ref, of);
    return isList(id) ? this.world.item(id, ref, of) : Promise.resolve(null);
  }

  private async field(id: LayerId, view: Box, zoom: number): Promise<LayerData> {
    try {
      const data = id === 'sats' ? await this.sky.view(view) : isList(id) ? await this.world.view(id, view, zoom) : null;
      if (!data) throw new Error(`osint: no list for ${id}`);
      this.known.set(id, { id, count: data.all ?? null, at: data.at, error: null });
      if (id !== 'webcams' || !data.points.length) return data;
      const { points: open, waiting } = await this.links.sift(data.points, [(view[0] + view[2]) / 2, (view[1] + view[3]) / 2]);
      // asked again soon: by then more of them have been looked at
      return { ...data, points: open, ...(waiting ? { stale: true } : {}) };
    } catch (e) {
      this.fell(id, e);
      throw silent(e);
    }
  }

  /** An open map asks every few seconds: the log hears of a silence once, until the source speaks or falls silent otherwise. */
  private fell(id: LayerId, e: unknown): void {
    const error = wordsOf(e);
    const before = this.known.get(id);
    if (before?.error !== error) this.ctx.log.warn(`osint: ${id} is silent: ${error}`);
    this.known.set(id, { ...(before ?? { id, count: null, at: null }), error });
  }

  /** Every webcam of the open map, for the wall of cameras. */
  webcams(): Promise<{ at: string; points: OsintPoint[] }> {
    return this.world.every('webcams');
  }

  /** The biggest of what is happening now, from the layers that watch the whole planet. A silent source is left out. */
  async now(): Promise<NowItem[]> {
    const at = this.ctx.clock.now().getTime();
    const lists = await Promise.all(
      NOW_LAYERS.map(async ([layer, most]) => {
        const data = await this.fresh(layer).catch(() => null);
        return (data?.points ?? [])
          .map((p): NowItem => ({ layer, point: p, rank: rankOf(layer, p, at) }))
          .sort((a, b) => b.rank - a.rank)
          .slice(0, most);
      }),
    );
    return lists.flat().sort((a, b) => b.rank - a.rank).slice(0, NOW_MAX);
  }

  /** The layer without yesterday's answer: when the new one is on its way, that one. */
  private async fresh(id: LayerId): Promise<LayerData> {
    const data = await this.layer(id);
    return data.stale ? ((await this.waiting.get(`${id} `)) ?? data) : data;
  }

  private file(def: LayerDef): string {
    return join(this.ctx.paths.dataDir, 'osint', `${def.id}.json`);
  }

  /** The answer of a slow layer as it was read last, perhaps before a restart. */
  private async stored(def: LayerDef): Promise<Kept | undefined> {
    if (def.ttl < LONG_LIFE) return undefined;
    const file = await readStored(this.file(def));
    if (!file || (def.ttl < 3600 && this.ctx.clock.now().getTime() - file.at > NEWS_MS)) return undefined;
    try {
      const { form, ...data } = JSON.parse(file.bytes.toString('utf8')) as LayerData & { form?: number };
      if (form !== FORM) return undefined;
      this.known.set(def.id, { id: def.id, count: data.lines.length || data.points.length, at: data.at, error: null });
      return { at: Date.parse(data.at), data };
    } catch {
      return undefined;
    }
  }

  private async store(def: LayerDef, data: LayerData): Promise<void> {
    // an answer with a silent part is not worth keeping, except the cameras: there the silent agency's are the ones known before
    if (def.ttl < LONG_LIFE || (data.partial && def.id !== 'roadcams') || data.points.length + data.lines.length === 0) return;
    await writeStored(this.file(def), JSON.stringify({ form: FORM, ...data }), Date.parse(data.at)).catch((e: unknown) => this.ctx.log.warn(`osint: ${def.id} not kept`, e));
  }

  /** What is asked: for the live sky the middle of the view, for the rest the whole planet. */
  private asked(def: LayerDef, view?: Box): { box: Box | null; whole: boolean } {
    if (def.id === 'air' && view && view[2] - view[0] <= AIR_VIEW && view[3] - view[1] <= AIR_VIEW) return askBox(view, 1);
    return { box: null, whole: true };
  }

  private async read(def: LayerDef, box: Box | null): Promise<Found> {
    const { ctx } = this;
    switch (def.id) {
      case 'air':
        return box ? airNear(ctx, box) : airWorld(await this.wholeSky());
      case 'ships':
        return ships(await worldLive(ctx));
      case 'mil':
        return military(ctx);
      case 'station':
        return this.sky.stations();
      case 'roadcams':
        return roadCameras(ctx, this.kept.get('roadcams')?.get('')?.data.points);
      case 'outages':
        return outages(ctx);
      case 'cables':
        return cables(ctx);
      case 'quakes':
        return quakes(ctx);
      case 'disasters':
        return disasters(ctx);
      case 'unrest':
        return unrest(ctx);
      case 'firms':
        return { points: this.firms() };
      case 'cases':
        return { points: this.casePoints() };
      default:
        return { points: [] };
    }
  }

  /** Pulse counts the sky every 16 minutes; right after a start it has not yet, and an empty sky would look like a broken one. */
  private async wholeSky(): ReturnType<typeof worldLive> {
    const live = await worldLive(this.ctx);
    if (live.planes.list.length) return live;
    await collectSky(this.ctx);
    return worldLive(this.ctx);
  }

  /** Our leads by town: the base keeps no addresses, so a town is one mark with its numbers. */
  private firms(): OsintPoint[] {
    return points(
      leadsService(this.ctx).byCity().map((c) => {
        const at = cityPoint(c.city);
        return point({
          id: `city-${c.city}`,
          lon: at?.lon,
          lat: at?.lat,
          title: c.city,
          kind: 'city',
          weight: Math.min(1, 0.2 + c.total / 250),
          facts: [
            ['total', c.total],
            ['waiting', c.waiting],
            ['written', c.written],
            ['replied', c.replied],
          ],
        });
      }),
    );
  }

  private casePoints(): OsintPoint[] {
    return points(
      this.cases().map((c) =>
        point({ id: `case-${c.id}`, lon: c.lon, lat: c.lat, title: c.title, kind: c.flags.some((f) => f.tone === 'bad') ? 'case-bad' : 'case', weight: 0.7, at: c.checkedAt, facts: [['asked', c.query], ['flags', c.flags.length]] }),
      ),
    );
  }
}

/** News and quakes fade within a day or two; a drought or a flood stands as long as its source calls it current. */
function rankOf(layer: LayerId, p: OsintPoint, now: number): number {
  const hours = p.at ? Math.max(0, now - Date.parse(p.at)) / HOUR : 24;
  // a quake is over in a minute, whichever list it came from
  const fade = layer === 'quakes' || p.kind.startsWith('quake') ? 0.5 ** (hours / 24) : layer === 'unrest' ? 0.5 ** (hours / 12) : layer === 'outages' ? 0.5 ** (hours / 36) : 1;
  // a drought stands for months: true, but not what is happening right now
  const share = p.kind === 'drought' ? 0.55 : layer === 'disasters' ? 1 : layer === 'quakes' ? 1.3 : layer === 'outages' ? 0.9 : 0.8;
  return Math.min(1, p.weight * fade * share);
}
