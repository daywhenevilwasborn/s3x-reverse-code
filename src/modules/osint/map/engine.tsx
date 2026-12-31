import { addProtocol, Map as LibreMap, Marker, setWorkerCount, setWorkerUrl, type ExpressionSpecification, type GeoJSONSource, type LayerSpecification, type MapGeoJSONFeature, type MapMouseEvent } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { CELL, type LayerData, type LayerItem, type OsintPoint, type Tile, type TileKind } from '../contract';
import { layerDef, LAYERS, type Box, type LayerId } from '../layers';
import { colorOf, drawIcon, ICON_RATIO, iconName, shapeOf } from './icons';
import { LAND, lookOf, mapStyle, type Look } from './style';

/**
 * The map of «Разведка»: a globe that turns into streets with buildings, and the layers on it. MapLibre draws; this file
 * is the only one that knows it. The window's policy stays strict: the library's worker is a file of ours, and every
 * tile and letter comes from the main process through the `osint://` protocol.
 */
setWorkerUrl(workerUrl);
// the library takes one by default: with many layers on, the ground would wait in one line behind every list of points
setWorkerCount(Math.max(2, Math.min(4, Math.floor(navigator.hardwareConcurrency / 3))));

export interface Loader {
  tile: (kind: TileKind, z: number, x: number, y: number) => Promise<Tile | null>;
  glyphs: (font: string, range: string) => Promise<Tile | null>;
}
let loader: Loader | null = null;
const NO_TILE = 'no tile';

const bytes = (t: Tile): ArrayBuffer => {
  const text = atob(t.data);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out.buffer;
};

addProtocol('osint', async ({ url }) => {
  const tile = /^osint:\/\/tile\/(\w+)\/(\d+)\/(\d+)\/(\d+)$/.exec(url);
  const letters = /^osint:\/\/glyphs\/([^/]+)\/(\d+-\d+)$/.exec(url);
  const got = tile ? await loader?.tile(tile[1] as TileKind, Number(tile[2]), Number(tile[3]), Number(tile[4])) : letters ? await loader?.glyphs(decodeURIComponent(letters[1]!), letters[2]!) : null;
  // an error, not an empty answer: an empty tile would stay on the map as a hole
  if (!got) throw new Error(NO_TILE);
  return { data: bytes(got) };
});

export interface View {
  zoom: number;
  lon: number;
  lat: number;
  box: Box;
}
export interface Picked {
  layer: LayerId;
  point: OsintPoint;
  /** the `at` of the answer the mark came with: `item` needs it */
  of?: string;
}
/** a mark of the view and how far it stands from its middle */
export interface Near extends Picked {
  metres: number;
}
export interface Hooks {
  /** the map came to rest somewhere else */
  view: (v: View) => void;
  pick: (p: Picked | null) => void;
  /** a single place of a `field` layer was clicked: all the map knows of it is its number */
  ask: (layer: LayerId, ref: number, of: string) => void;
  hover: (p: Picked | null, x: number, y: number) => void;
}

/** craft move on between two answers of their source, along their course at their speed */
const MOVING: ReadonlySet<LayerId> = new Set(['air', 'mil', 'ships']);
const MOVE_MS = 1000;
/** a place heard longer ago than this is not drawn further: it would be a guess */
const GUESS_S = { air: 1500, mil: 300, ships: 1200 } as Record<LayerId, number>;
/** marks that lie on the ground and turn with it */
const FLAT: ReadonlySet<LayerId> = new Set(['air', 'mil', 'ships']);
/** the zoom from which a mark wears its name; few and important ones always */
const NAMED: Partial<Record<LayerId, number>> = { station: 0, cases: 0, mil: 4.5, disasters: 3.5, quakes: 5, outages: 2.5, firms: 4, air: 8, ships: 9.5, power: 10, bases: 9, datacenters: 9, airports: 7, sats: 24, webcams: 12, fires: 24, masts: 24, cams: 24, plates: 24, smog: 24, unrest: 24, roadcams: 13, cables: 6 };
const CONE_ZOOM = 14;
const CONE_M = 34;
const EARTH_M = 6_371_000;
const RAD = Math.PI / 180;

/** Where one gets from a place going `m` metres by the course (degrees from north). */
export function ahead(lon: number, lat: number, course: number, m: number): [number, number] {
  const d = m / EARTH_M;
  const a = course * RAD;
  const p = lat * RAD;
  const lat2 = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(a));
  const lon2 = lon * RAD + Math.atan2(Math.sin(a) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(lat2));
  return [((lon2 / RAD + 540) % 360) - 180, lat2 / RAD];
}

type Features = { type: 'FeatureCollection'; features: { type: 'Feature'; properties: Record<string, unknown>; geometry: { type: 'Point'; coordinates: number[] } | { type: 'Polygon'; coordinates: number[][][] } | { type: 'MultiLineString'; coordinates: number[][][] } }[] };
const collection = (features: Features['features']): Features => ({ type: 'FeatureCollection', features });
type Expr = ExpressionSpecification;
const sized = (...stops: (number | unknown[])[]): Expr => ['interpolate', ['linear'], ['zoom'], ...stops] as unknown as Expr;
const times = (n: number): unknown[] => ['*', n, ['get', 'size']];
/** how big a mark of many places is: ten times as many make it one step bigger */
const grown = (first: number, step: number): unknown[] => ['+', first, ['*', step, ['log10', ['get', 'n']]]];
/** names of the weightiest places of a `field` layer are read from this high */
const FAR_NAMED: ReadonlySet<LayerId> = new Set(['airports', 'power', 'datacenters']);

export class OsintMap {
  private readonly map: LibreMap;
  private readonly data = new Map<LayerId, LayerData>();
  private readonly timer: number;
  private readonly watch: ResizeObserver;
  private readonly ring: Marker;
  private readonly waiting: (() => void)[] = [];
  private ready = false;
  private look: Look = 'dark';
  private chosen: Picked | null = null;
  private path: LayerItem['path'] = [];

  constructor(
    box: HTMLElement,
    load: Loader,
    language: string,
    start: { lon: number; lat: number; zoom: number },
    private readonly hooks: Hooks,
  ) {
    loader = load;
    this.map = new LibreMap({
      container: box,
      style: mapStyle(language),
      center: [start.lon, start.lat],
      zoom: start.zoom,
      // a street is opened as `fly` shows it: from the side
      pitch: start.zoom >= 14 ? 58 : 0,
      bearing: start.zoom >= 14 ? -18 : 0,
      minZoom: 0.8,
      maxZoom: 19.5,
      maxPitch: 75,
      attributionControl: false,
      fadeDuration: 180,
      canvasContextAttributes: { antialias: true, powerPreference: 'high-performance' },
    });
    // the marks do not wait for the streets: `load` comes only after every tile of the first view, and a source may be slow
    this.map.once('style.load', () => {
      this.ready = true;
      for (const job of this.waiting.splice(0)) job();
      this.tell();
    });
    this.map.on('error', ({ error }) => {
      // a tile that did not come is not a failure of the map: its parent is drawn instead
      if (!error.message.includes(NO_TILE)) console.warn(`osint map: ${error.message}`);
    });
    this.map.on('moveend', () => this.tell());
    this.map.on('click', (e) => void this.click(e));
    this.map.on('mousemove', (e) => {
      const hit = this.at(e);
      this.map.getCanvas().style.cursor = hit ? 'pointer' : '';
      this.hooks.hover(hit && 'point' in hit ? hit : null, e.point.x, e.point.y);
    });
    this.map.on('mouseout', () => this.hooks.hover(null, 0, 0));
    // the map moves under a still pointer: the hint would stand over another place
    this.map.on('movestart', () => this.hooks.hover(null, 0, 0));
    const ring = document.createElement('span');
    ring.className = 'osint-ring';
    this.ring = new Marker({ element: ring, opacityWhenCovered: '0' });
    this.watch = new ResizeObserver(() => this.map.resize());
    this.watch.observe(box);
    this.timer = window.setInterval(() => this.move(), MOVE_MS);
  }

  dispose(): void {
    window.clearInterval(this.timer);
    this.watch.disconnect();
    this.map.remove();
  }

  /** Runs once the style stands; before that the library has nowhere to put a layer. */
  private when(job: () => void): void {
    if (this.ready) job();
    else this.waiting.push(job);
  }

  private tell(): void {
    this.hooks.view(this.view());
  }

  view(): View {
    const c = this.map.getCenter();
    const b = this.map.getBounds();
    const whole = b.getEast() - b.getWest() >= 360;
    const lon = (v: number) => Math.max(-180, Math.min(180, v));
    const lat = (v: number) => Math.max(-90, Math.min(90, v));
    return { zoom: this.map.getZoom(), lon: c.lng, lat: c.lat, box: [whole ? -180 : lon(b.getWest()), lat(b.getSouth()), whole ? 180 : lon(b.getEast()), lat(b.getNorth())] };
  }

  // ── looks ─────────────────────────────────────────────────────────────────

  setLook(look: Look): void {
    this.look = look;
    this.when(() => {
      for (const l of this.map.getStyle().layers) {
        const own = lookOf(l.id);
        if (own) this.map.setLayoutProperty(l.id, 'visibility', own === this.look ? 'visible' : 'none');
        // over a photograph the roads are only a hint, and the night has none
        if (l.id.startsWith('road-')) this.map.setPaintProperty(l.id, 'line-opacity', look === 'dark' ? 1 : look === 'day' ? 0.35 : 0.18);
      }
      this.map.setPaintProperty('ground', 'background-color', look === 'dark' ? LAND : '#04070c');
    });
  }

  show(layer: 'radar' | 'buildings', on: boolean): void {
    this.when(() => this.map.setLayoutProperty(layer, 'visibility', on ? 'visible' : 'none'));
  }

  // ── camera ────────────────────────────────────────────────────────────────

  fly(lon: number, lat: number, zoom: number): void {
    this.map.flyTo({ center: [lon, lat], zoom, pitch: zoom >= 14 ? 58 : zoom >= 9 ? 30 : 0, bearing: zoom >= 14 ? -18 : 0, speed: 1.5, curve: 1.5, maxDuration: 4500 });
  }

  fit(box: readonly [number, number, number, number]): void {
    // a house or a street is looked at from the side, a town and a country from above
    const close = box[2] - box[0] < 0.03;
    this.map.fitBounds([box[0], box[1], box[2], box[3]], { padding: 90, maxZoom: 15.8, pitch: close ? 58 : 0, bearing: close ? -18 : 0, speed: 1.5, maxDuration: 4500 });
  }

  zoomBy(d: number): void {
    this.map.easeTo({ zoom: this.map.getZoom() + d, duration: 300 });
  }

  /** North up, seen from straight above. */
  level(): void {
    this.map.easeTo({ bearing: 0, pitch: 0, duration: 500 });
  }

  tilt(): void {
    this.map.easeTo({ pitch: this.map.getPitch() > 20 ? 0 : 60, duration: 600 });
  }

  // ── the layers ────────────────────────────────────────────────────────────

  give(data: LayerData): void {
    this.data.set(data.id, data);
    this.when(() => {
      if (this.data.get(data.id) !== data) return;
      this.ensure(data.id);
      this.draw(data.id);
      if (this.chosen?.layer === data.id) this.follow();
      if (data.id === 'cams' || data.id === 'plates') this.cones();
    });
  }

  drop(id: LayerId): void {
    this.data.delete(id);
    this.when(() => {
      if (this.data.has(id)) return;
      for (const l of this.map.getStyle().layers) if (l.id.endsWith(`~${id}`)) this.map.removeLayer(l.id);
      for (const source of [`points~${id}`, `lines~${id}`, `cells~${id}`]) if (this.map.getSource(source)) this.map.removeSource(source);
      if (id === 'cams' || id === 'plates') this.cones();
    });
  }

  /** What a craft's place is now: the last heard one, moved on along its course. */
  private place(id: LayerId, p: OsintPoint, now: number): [number, number] {
    if (!MOVING.has(id) || !p.speed || p.course === null || !p.at) return [p.lon, p.lat];
    const s = (now - Date.parse(p.at)) / 1000;
    return s > 1 ? ahead(p.lon, p.lat, p.course, p.speed * Math.min(s, GUESS_S[id])) : [p.lon, p.lat];
  }

  private draw(id: LayerId): void {
    const data = this.data.get(id);
    if (!data) return;
    const now = Date.now();
    const features = data.points.map((p, i): Features['features'][number] => {
      const shape = shapeOf(id, p.kind);
      const color = colorOf(id, p.kind);
      const icon = shape ? iconName(shape, color) : '';
      if (icon && !this.map.hasImage(icon)) {
        const image = drawIcon(icon);
        if (image) this.map.addImage(icon, image, { pixelRatio: ICON_RATIO });
      }
      return { type: 'Feature', properties: { i, color, size: 0.7 + p.weight * (id === 'power' || id === 'airports' ? 0.45 : 0.9), title: p.title, turn: FLAT.has(id) ? (p.course ?? 0) : 0, ...(icon ? { icon } : {}) }, geometry: { type: 'Point', coordinates: this.place(id, p, now) } };
    });
    this.source(`points~${id}`)?.setData(collection(features));
    if (data.cells) this.drawCells(id, data);
    this.source(`lines~${id}`)?.setData(collection(data.lines.map((l, i) => ({ type: 'Feature', properties: { i, color: l.color, title: l.title }, geometry: { type: 'MultiLineString', coordinates: l.parts } }))));
  }

  /** The marks of a `field` layer from afar: lights whose size says how many places they stand for. */
  private drawCells(id: LayerId, data: LayerData): void {
    const cells = data.cells ?? [];
    const colors = (data.kinds ?? []).map((k) => colorOf(id, k));
    const features: Features['features'] = [];
    for (let i = 0; i < cells.length; i += CELL) {
      features.push({ type: 'Feature', properties: { i: i / CELL, n: cells[i + 2]!, color: colors[cells[i + 4]!] ?? layerDef(id).color }, geometry: { type: 'Point', coordinates: [cells[i]!, cells[i + 1]!] } });
    }
    this.source(`cells~${id}`)?.setData(collection(features));
  }

  private source(id: string): GeoJSONSource | undefined {
    return this.map.getSource(id) as GeoJSONSource | undefined;
  }

  /** The sources and the drawn layers of one layer of ours, put in the order of the list whatever was switched on first. */
  private ensure(id: LayerId): void {
    if (this.map.getSource(`points~${id}`)) return;
    const def = layerDef(id);
    const order = LAYERS.findIndex((l) => l.id === id);
    const drawn = this.map.getStyle().layers;
    const next = LAYERS.slice(order + 1).flatMap((l) => drawn.filter((d) => d.id.endsWith(`~${l.id}`)))[0]?.id;
    const add = (layer: LayerSpecification) => this.map.addLayer(layer, next);
    const points = `points~${id}`;
    this.map.addSource(points, { type: 'geojson', data: collection([]), ...(def.cluster ? { cluster: true, clusterRadius: 42, clusterMaxZoom: 11 } : {}) });
    this.map.addSource(`lines~${id}`, { type: 'geojson', data: collection([]) });
    const single = ['!', ['has', 'point_count']];
    if (def.scope === 'field') {
      this.map.addSource(`cells~${id}`, { type: 'geojson', data: collection([]), buffer: 16, tolerance: 0 });
      const few = id === 'sats';
      // a list with one mark in a town would be lost in the dark if it were drawn as finely as a million masts
      const rare = id === 'radars' || id === 'webcams';
      add({ id: `haze~${id}`, type: 'circle', source: `cells~${id}`, filter: ['>', ['get', 'n'], 30] as unknown as Expr, paint: { 'circle-color': ['get', 'color'], 'circle-radius': sized(1, grown(2, 2.4), 9, grown(4, 4)), 'circle-blur': 1, 'circle-opacity': 0.16 } });
      add({ id: `field~${id}`, type: 'circle', source: `cells~${id}`, paint: { 'circle-color': ['get', 'color'], 'circle-radius': few ? sized(1, 1.2, 5, 2.4) : rare ? sized(1, 0.9, 4, 1.5, 7, 3.2) : sized(1, grown(0.75, 0.5), 6, grown(1.2, 0.8), 11, grown(2.2, 1.4)), 'circle-opacity': few || rare ? 0.8 : (['interpolate', ['linear'], ['log10', ['get', 'n']], 0, 0.55, 2, 0.95] as unknown as Expr), 'circle-blur': 0.15 } });
    }
    add({ id: `line~${id}`, type: 'line', source: `lines~${id}`, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': sized(1, 0.8, 6, 1.5, 12, 2.5), 'line-opacity': id === 'station' ? 0.35 : 0.6 } });
    add({ id: `glow~${id}`, type: 'circle', source: points, filter: ['all', single, ['>', ['get', 'size'], 0.95]] as unknown as Expr, paint: { 'circle-color': ['get', 'color'], 'circle-radius': sized(1, times(11), 8, times(20)), 'circle-blur': 1, 'circle-opacity': 0.32 } });
    add({ id: `dot~${id}`, type: 'circle', source: points, filter: ['all', single, ['!', ['has', 'icon']]] as unknown as Expr, paint: { 'circle-color': ['get', 'color'], 'circle-opacity': id === 'smog' ? 0.75 : 0.3, 'circle-radius': id === 'smog' ? sized(7, 3, 12, 8) : sized(1, times(4), 8, times(9)), 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 1.2, 'circle-stroke-opacity': 0.95 } });
    const crowd = id === 'air' || id === 'ships';
    add({
      id: `mark~${id}`,
      type: 'symbol',
      source: points,
      filter: ['all', single, ['has', 'icon']] as unknown as Expr,
      layout: {
        'icon-image': ['get', 'icon'],
        // thousands of them over one country: from afar they are a mist over the map, not a lid on it
        'icon-size': crowd ? sized(1, times(0.16), 4, times(0.34), 7, times(0.75), 14, times(0.85)) : sized(1, times(id === 'cables' ? 0.22 : 0.62), 7, times(id === 'cables' ? 0.4 : 0.75), 14, times(0.85)),
        'icon-rotate': ['get', 'turn'],
        'icon-rotation-alignment': FLAT.has(id) ? 'map' : 'viewport',
        'icon-pitch-alignment': FLAT.has(id) ? 'map' : 'viewport',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    });
    const named = FAR_NAMED.has(id) ? 2.5 : (NAMED[id] ?? 24);
    if (named < 24) {
      add({
        id: `name~${id}`,
        type: 'symbol',
        source: points,
        minzoom: named,
        filter: single as unknown as Expr,
        layout: { 'text-field': ['get', 'title'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-anchor': 'top', 'text-offset': [0, 1.1], 'text-max-width': 14, 'text-optional': true, 'symbol-sort-key': ['-', 0, ['get', 'size']] },
        paint: { 'text-color': ['get', 'color'], 'text-halo-color': 'rgba(3,4,6,0.92)', 'text-halo-width': 1.4 },
      });
    }
    if (def.cluster) {
      add({ id: `many~${id}`, type: 'circle', source: points, filter: ['has', 'point_count'], paint: { 'circle-color': 'rgba(8,10,13,0.86)', 'circle-stroke-color': def.color, 'circle-stroke-width': 1.2, 'circle-stroke-opacity': 0.85, 'circle-radius': ['interpolate', ['linear'], ['log10', ['get', 'point_count']], 0, 9, 1, 12, 2, 16, 3.3, 24] } });
      add({ id: `count~${id}`, type: 'symbol', source: points, filter: ['has', 'point_count'], layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': def.color } });
    }
  }

  private move(): void {
    if (!this.ready || document.hidden) return;
    // on the whole globe a second moves nothing one could see
    if (this.map.getZoom() < 5 && Math.floor(Date.now() / MOVE_MS) % 5 !== 0) return;
    for (const id of MOVING) if (this.data.has(id) && !this.map.isMoving()) this.draw(id);
    if (this.chosen && MOVING.has(this.chosen.layer)) this.follow();
  }

  /** Where the cameras look, once the streets are close enough to see it. */
  private cones(): void {
    const features = (['cams', 'plates', 'radars'] as const).flatMap((id) =>
      (this.data.get(id)?.points ?? [])
        .filter((p) => p.course !== null)
        .map((p): Features['features'][number] => {
          const arc = [-28, -14, 0, 14, 28].map((d) => ahead(p.lon, p.lat, p.course! + d, CONE_M));
          return { type: 'Feature', properties: { color: layerDef(id).color }, geometry: { type: 'Polygon', coordinates: [[[p.lon, p.lat], ...arc, [p.lon, p.lat]]] } };
        }),
    );
    if (!this.source('cones')) {
      if (!features.length) return;
      this.map.addSource('cones', { type: 'geojson', data: collection([]) });
      const first = this.map.getStyle().layers.find((l) => l.id.includes('~'))?.id;
      this.map.addLayer({ id: 'cones', type: 'fill', source: 'cones', minzoom: CONE_ZOOM, paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.22 } }, first);
    }
    this.source('cones')?.setData(collection(features));
  }

  // ── choosing ──────────────────────────────────────────────────────────────

  /** The mark under the cursor (the nearest layer above first), the cluster, or the light of a `field` layer. */
  private at(e: MapMouseEvent): Picked | { cluster: MapGeoJSONFeature } | { layer: LayerId; cell: number[]; of: string } | null {
    if (!this.ready) return null;
    const layers = this.map.getStyle().layers.map((l) => l.id).filter((id) => /^(?:mark|dot|many|line|field)~/.test(id));
    if (!layers.length) return null;
    const { x, y } = e.point;
    const hits = this.map.queryRenderedFeatures([[x - 5, y - 5], [x + 5, y + 5]], { layers });
    const hit = hits.find((f) => !/^(?:line|field)~/.test(f.layer.id)) ?? hits.find((f) => f.layer.id.startsWith('field~')) ?? hits[0];
    if (!hit) return null;
    const id = hit.layer.id.split('~')[1] as LayerId;
    if (hit.properties['point_count']) return { cluster: hit };
    const i = Number(hit.properties['i']);
    const of = this.data.get(id)?.at ?? '';
    if (hit.layer.id.startsWith('field~')) {
      const cell = this.data.get(id)?.cells?.slice(i * CELL, (i + 1) * CELL);
      return cell?.length ? { layer: id, cell, of } : null;
    }
    if (hit.layer.id.startsWith('line~')) {
      const line = this.data.get(id)?.lines[i];
      return line ? { layer: id, point: { id: line.id, lon: e.lngLat.lng, lat: e.lngLat.lat, title: line.title, kind: id === 'station' ? 'station' : 'cable', weight: 0.4, at: null, course: null, speed: null, url: '', image: '', facts: [] } } : null;
    }
    const point = this.data.get(id)?.points[i];
    return point ? { layer: id, point, ...(point.ref === undefined ? {} : { of }) } : null;
  }

  private async click(e: MapMouseEvent): Promise<void> {
    const hit = this.at(e);
    if (hit && 'cluster' in hit) {
      const [lon, lat] = (hit.cluster.geometry as unknown as { coordinates: [number, number] }).coordinates;
      const zoom = await this.source(hit.cluster.source)?.getClusterExpansionZoom(Number(hit.cluster.properties['cluster_id'])).catch(() => null);
      this.map.easeTo({ center: [lon, lat], zoom: Math.max(this.map.getZoom() + 1, zoom ?? 0), duration: 600 });
      return;
    }
    if (hit && 'cell' in hit) {
      const [lon, lat, n, ref] = hit.cell as [number, number, number, number];
      if (n > 1) this.map.easeTo({ center: [lon, lat], zoom: this.map.getZoom() + 2.2, duration: 700 });
      else this.hooks.ask(hit.layer, ref, hit.of);
      return;
    }
    this.hooks.pick(hit);
  }

  /** `path` = the way the chosen thing goes, when its source knows it (a satellite). */
  select(p: Picked | null, path: LayerItem['path'] = []): void {
    this.chosen = p;
    this.path = path;
    this.when(() => {
      if (this.chosen !== p) return;
      if (p) this.follow();
      else {
        this.ring.remove();
        this.source('ahead')?.setData(collection([]));
      }
    });
  }

  /** The ring stays on the chosen mark, and a craft shows where a quarter of an hour will take it. */
  private follow(): void {
    if (!this.chosen) return;
    const { layer, point } = this.chosen;
    const fresh = this.data.get(layer)?.points.find((p) => p.id === point.id) ?? point;
    const at = this.place(layer, fresh, Date.now());
    this.ring.setLngLat(at).addTo(this.map);
    const steps = MOVING.has(layer) && fresh.speed && fresh.course !== null ? Array.from({ length: 16 }, (_, i) => ahead(at[0], at[1], fresh.course!, fresh.speed! * i * 60)) : [];
    if (!this.source('ahead')) {
      if (!steps.length && !this.path.length) return;
      this.map.addSource('ahead', { type: 'geojson', data: collection([]) });
      this.map.addLayer({ id: 'ahead', type: 'line', source: 'ahead', paint: { 'line-color': '#e8ecf1', 'line-width': 1.2, 'line-opacity': 0.7, 'line-dasharray': [2, 3] } });
    }
    // a line over the 180th meridian would cross the whole map
    const broken = steps.some((p, i) => i > 0 && Math.abs(p[0] - steps[i - 1]![0]) > 180);
    const parts = this.path.length ? this.path : steps.length && !broken ? [steps] : [];
    this.source('ahead')?.setData(collection(parts.length ? [{ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: parts } }] : []));
  }

  /** What stands in the view: how many of each layer, and the ones nearest to its middle. */
  inView(limit = 40): { counts: Partial<Record<LayerId, number>>; near: Near[] } {
    const v = this.view();
    const now = Date.now();
    const counts: Partial<Record<LayerId, number>> = {};
    const near: { p: Picked; d: number }[] = [];
    const k = Math.cos(v.lat * RAD);
    for (const [id, data] of this.data) {
      const cells = data.cells ?? [];
      for (let i = 0; i < cells.length; i += CELL) {
        const [lon, lat, n] = [cells[i]!, cells[i + 1]!, cells[i + 2]!];
        if (lon >= v.box[0] && lon <= v.box[2] && lat >= v.box[1] && lat <= v.box[3]) counts[id] = (counts[id] ?? 0) + n;
      }
      for (const point of data.points) {
        const [lon, lat] = this.place(id, point, now);
        if (lon < v.box[0] || lon > v.box[2] || lat < v.box[1] || lat > v.box[3]) continue;
        if (!cells.length) counts[id] = (counts[id] ?? 0) + 1;
        near.push({ p: { layer: id, point, ...(point.ref === undefined ? {} : { of: data.at }) }, d: ((lon - v.lon) * k) ** 2 + (lat - v.lat) ** 2 });
      }
    }
    near.sort((a, b) => a.d - b.d);
    return { counts, near: near.slice(0, limit).map((n) => ({ ...n.p, metres: Math.sqrt(n.d) * RAD * EARTH_M })) };
  }
}
