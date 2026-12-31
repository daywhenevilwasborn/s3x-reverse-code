import { cityPoint } from '@modules/finder/api';
import { leadsService } from '@modules/leads/api';
import { worldLive } from '@modules/pulse/api';
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { CaseRow, LayerData, LayerState, NowItem, OsintPoint } from './contract';
import { point, points, Throttled, type Found } from './feeds/common';
import { disasters, quakes, smog } from './feeds/earth';
import { cables, datacenters, outages } from './feeds/net';
import { unrest } from './feeds/news';
import { isOsmLayer, OsmFeed } from './feeds/overpass';
import { roadCameras } from './feeds/roads';
import { airNear, airWorld, military, ships, StationFeed } from './feeds/sky';
import { askBox, layerDef, LAYERS, type Box, type LayerDef, type LayerId } from './layers';

/** Views of one layer that stay in memory: going back to a place asks nothing. */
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
/** A list that lives longer than this (seconds) is kept in the base as well: its source gives it only once an hour. */
const LONG_LIFE = 86_400;

interface Kept {
  at: number;
  data: LayerData;
}

export class LayerService {
  private readonly kept = new Map<LayerId, Map<string, Kept>>();
  private readonly waiting = new Map<string, Promise<LayerData>>();
  private readonly failed = new Map<string, { at: number; error: Error }>();
  private readonly known = new Map<LayerId, LayerState>();
  private readonly osm: OsmFeed;
  private readonly iss: StationFeed;

  constructor(
    private readonly ctx: AppContext,
    private readonly cases: () => CaseRow[],
  ) {
    this.osm = new OsmFeed(ctx);
    this.iss = new StationFeed(ctx);
  }

  states(): LayerState[] {
    return LAYERS.map((l) => this.known.get(l.id) ?? { id: l.id, count: null, at: null, error: null });
  }

  /** A layer's points: fresh ones from memory, else from the source; when the source is silent, the last ones it gave. */
  async layer(id: LayerId, view?: Box): Promise<LayerData> {
    const def = layerDef(id);
    const asked = this.asked(def, view);
    if (!asked) return { id, at: nowIso(this.ctx.clock), points: [], lines: [], partial: true };
    const key = asked.box?.join(',') ?? '';
    const store = this.kept.get(id) ?? new Map<string, Kept>();
    this.kept.set(id, store);
    const hit = store.get(key) ?? this.stored(def);
    if (hit && !store.has(key)) store.set(key, hit);
    const now = this.ctx.clock.now().getTime();
    // the dossiers lie in our own base: a new one is on the map at once
    if (hit && id !== 'cases' && now - hit.at < def.ttl * 1000) return hit.data;
    const wait = `${id} ${key}`;
    const rest = this.failed.get(wait);
    if (rest && now - rest.at < (rest.error instanceof Throttled ? THROTTLED_MS : REST_MS)) {
      if (hit) return hit.data;
      throw rest.error;
    }
    const busy = this.waiting.get(wait);
    if (busy) return busy;
    const job = this.read(def, asked.box)
      .then((found): LayerData => {
        const data = { id, at: nowIso(this.ctx.clock), points: found.points, lines: found.lines ?? [], partial: (found.partial ?? false) || !asked.whole };
        store.delete(key);
        store.set(key, { at: this.ctx.clock.now().getTime(), data });
        this.store(def, data);
        while (store.size > VIEWS_KEEP) store.delete(store.keys().next().value!);
        this.failed.delete(wait);
        this.known.set(id, { id, count: data.lines.length || data.points.length, at: data.at, error: null });
        return data;
      })
      .catch((e: unknown) => {
        const error = e instanceof Error ? e : new Error(String(e));
        this.failed.set(wait, { at: this.ctx.clock.now().getTime(), error });
        this.known.set(id, { ...(this.known.get(id) ?? { id, count: null, at: null }), error: error.message.slice(0, 200) });
        if (hit) return hit.data;
        throw error;
      })
      .finally(() => this.waiting.delete(wait));
    this.waiting.set(wait, job);
    return job;
  }

  /** The biggest of what is happening now, from the layers that watch the whole planet. A silent source is left out. */
  async now(): Promise<NowItem[]> {
    const at = this.ctx.clock.now().getTime();
    const lists = await Promise.all(
      NOW_LAYERS.map(async ([layer, most]) => {
        const data = await this.layer(layer).catch(() => null);
        return (data?.points ?? [])
          .map((p): NowItem => ({ layer, point: p, rank: rankOf(layer, p, at) }))
          .sort((a, b) => b.rank - a.rank)
          .slice(0, most);
      }),
    );
    return lists.flat().sort((a, b) => b.rank - a.rank).slice(0, NOW_MAX);
  }

  /** The list of a slow layer as it was read last, perhaps before a restart. */
  private stored(def: LayerDef): Kept | undefined {
    if (def.ttl <= LONG_LIFE) return undefined;
    const row = this.ctx.db.prepare('SELECT read_at, data FROM osint_lists WHERE layer = ?').get(def.id) as { read_at: string; data: string } | undefined;
    if (!row) return undefined;
    const data = JSON.parse(row.data) as LayerData;
    this.known.set(def.id, { id: def.id, count: data.lines.length || data.points.length, at: data.at, error: null });
    return { at: Date.parse(row.read_at), data };
  }

  private store(def: LayerDef, data: LayerData): void {
    // an answer with a silent part is not worth a week
    if (def.ttl <= LONG_LIFE || data.partial || data.points.length + data.lines.length === 0) return;
    this.ctx.db.prepare('INSERT INTO osint_lists (layer, read_at, data) VALUES (?, ?, ?) ON CONFLICT (layer) DO UPDATE SET read_at = excluded.read_at, data = excluded.data').run(def.id, data.at, JSON.stringify(data));
  }

  /** What is asked for a view: whole cells for a `view` layer, nothing at all when it needs a view and has none. */
  private asked(def: LayerDef, view?: Box): { box: Box | null; whole: boolean } | null {
    if (def.id === 'air' && view && view[2] - view[0] <= AIR_VIEW && view[3] - view[1] <= AIR_VIEW) return askBox(view, 1);
    if (def.scope === 'world') return { box: null, whole: true };
    return view ? askBox(view, def.cell) : null;
  }

  private async read(def: LayerDef, box: Box | null): Promise<Found> {
    const { ctx } = this;
    if (box && isOsmLayer(def.id)) return this.osm.read(def.id, box);
    switch (def.id) {
      case 'air':
        return box ? airNear(ctx, box) : airWorld(await worldLive(ctx));
      case 'ships':
        return ships(await worldLive(ctx));
      case 'mil':
        return military(ctx);
      case 'station':
        return this.iss.read();
      case 'roadcams':
        return roadCameras(ctx);
      case 'outages':
        return outages(ctx);
      case 'cables':
        return cables(ctx);
      case 'datacenters':
        return datacenters(ctx);
      case 'quakes':
        return quakes(ctx);
      case 'disasters':
        return disasters(ctx);
      case 'smog':
        return box ? smog(ctx, box) : { points: [] };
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
