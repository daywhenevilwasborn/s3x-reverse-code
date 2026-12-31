import type { OsintPoint } from '../contract';
import type { Box, LayerId } from '../layers';
import { getText, num, point, points, str, type FeedDeps, type Found } from './common';

/** What people have put on OpenStreetMap: cameras, plate readers, masts, power stations, military grounds. */
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
/** Objects one answer may hold; more than that is a view too wide, and the layer says so. */
export const OSM_MAX = 4000;
/** The free servers give a guest two slots; one request at a time with a pause keeps us a polite one. */
const PAUSE_MS = 1200;

type OsmLayer = Extract<LayerId, 'cams' | 'plates' | 'masts' | 'power' | 'bases'>;

const FILTERS: Record<OsmLayer, string[]> = {
  cams: ['node["man_made"="surveillance"]["surveillance:type"!~"^(ALPR|gunshot_detector)$"]'],
  plates: ['node["man_made"="surveillance"]["surveillance:type"="ALPR"]'],
  masts: ['nwr["man_made"~"^(mast|tower)$"]["tower:type"="communication"]', 'nwr["man_made"="communications_tower"]'],
  power: ['nwr["power"="plant"]', 'nwr["power"="substation"]["voltage"~"^[1-9][0-9]{5}"]'],
  bases: ['nwr["military"~"^(airfield|base|naval_base|barracks|range|training_area)$"]', 'nwr["landuse"="military"]["name"]'],
};

export const isOsmLayer = (id: LayerId): id is OsmLayer => id in FILTERS;

export function osmQuery(layer: OsmLayer, box: Box): string {
  const at = `(${box[1]},${box[0]},${box[3]},${box[2]})`;
  return `[out:json][timeout:25];(${FILTERS[layer].map((f) => `${f}${at};`).join('')});out center tags qt ${OSM_MAX};`;
}

const COMPASS: Record<string, number> = { N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5, S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5 };

/** «45», «NE» or «30;210» (the first one counts) as degrees. */
export function degrees(raw: string): number | null {
  const first = raw.split(/[;,-]/)[0]!.trim();
  const n = COMPASS[first.toUpperCase()] ?? num(first);
  return n === null || n === undefined ? null : ((n % 360) + 360) % 360;
}

type Tags = Record<string, string>;

/** «12 MW» or «12000 kW» as megawatts; a number without a unit says nothing (some mean watts, some megawatts). */
export function megawatts(raw: string): number | null {
  const m = /^([\d.,]+)\s*(GW|MW|kW|W)/i.exec(raw.trim());
  const n = m ? num(m[1]!.replace(',', '.')) : null;
  if (n === null) return null;
  const unit = m![2]!.toUpperCase();
  return unit === 'GW' ? n * 1000 : unit === 'MW' ? n : unit === 'KW' ? n / 1000 : n / 1e6;
}

function describe(layer: OsmLayer, t: Tags): Pick<OsintPoint, 'title' | 'kind' | 'weight' | 'course'> & { facts: Parameters<typeof point>[0]['facts'] } {
  const name = str(t['name']);
  // a camera on someone's own house may name its owner: people are not what this section is about
  const operator = t['operator:type'] === 'private' ? '' : str(t['operator']);
  switch (layer) {
    case 'cams':
    case 'plates': {
      const type = str(t['camera:type']);
      return {
        title: name,
        kind: layer === 'plates' ? 'alpr' : type === 'dome' ? 'dome' : type === 'panning' ? 'panning' : 'fixed',
        weight: 0.25,
        course: degrees(str(t['camera:direction'] ?? t['direction'])),
        facts: [['operator', operator], ['zone', str(t['surveillance:zone']) || str(t['surveillance'])], ['mount', str(t['camera:mount'])], ['height', t['height'] ? `${str(t['height'])} m` : ''], ['maker', str(t['manufacturer'] ?? t['brand'])]],
      };
    }
    case 'masts': {
      const h = num(str(t['height']).replace(/\s*m$/, ''));
      const nets = Object.keys(t).filter((k) => k.startsWith('communication:') && t[k] !== 'no').map((k) => k.slice(14).replace(/_/g, ' '));
      return { title: name, kind: 'mast', weight: h ? Math.min(1, 0.2 + h / 300) : 0.25, course: null, facts: [['operator', operator], ['height', h ? `${h} m` : ''], ['signal', nets.slice(0, 5).join(', ')]] };
    }
    case 'power': {
      if (t['power'] === 'substation') return { title: name, kind: 'substation', weight: 0.25, course: null, facts: [['operator', operator], ['output', `${Math.round((num(str(t['voltage']).split(';')[0]) ?? 0) / 1000)} kV`]] };
      const mw = megawatts(str(t['plant:output:electricity']));
      return { title: name, kind: 'plant', weight: mw ? Math.min(1, 0.3 + mw / 2500) : 0.3, course: null, facts: [['energy', str(t['plant:source'])], ['output', mw && mw >= 0.1 ? `${mw >= 10 ? Math.round(mw) : Math.round(mw * 10) / 10} MW` : ''], ['operator', operator]] };
    }
    case 'bases':
      return { title: name, kind: ['airfield', 'naval_base', 'range', 'training_area'].includes(t['military'] ?? '') ? t['military']! : 'base', weight: 0.4, course: null, facts: [['operator', operator]] };
  }
}

export function parseOsm(layer: OsmLayer, j: unknown): OsintPoint[] {
  type Element = { type?: string; id?: number; lat?: number; lon?: number; center?: { lat?: number; lon?: number }; tags?: Tags };
  const list = (j as { elements?: Element[] })?.elements ?? [];
  return points(
    list.map((e) => {
      const d = describe(layer, e.tags ?? {});
      return point({ id: `osm-${e.type?.[0] ?? 'n'}${e.id}`, lon: e.lon ?? e.center?.lon, lat: e.lat ?? e.center?.lat, ...d, url: `https://www.openstreetmap.org/${e.type ?? 'node'}/${e.id}` });
    }),
  );
}

export class OsmFeed {
  /** the end of the line of requests: the next one starts after it */
  private line: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: FeedDeps) {}

  read(layer: OsmLayer, box: Box): Promise<Found> {
    const turn = this.line.then(() => this.ask(layer, box));
    this.line = turn.catch(() => undefined).then(() => this.deps.clock.wait(PAUSE_MS));
    return turn;
  }

  private async ask(layer: OsmLayer, box: Box): Promise<Found> {
    const body = `data=${encodeURIComponent(osmQuery(layer, box))}`;
    let last: unknown = null;
    for (const server of SERVERS) {
      try {
        const j = JSON.parse(await getText(this.deps, server, 32_000, { method: 'POST', body })) as { remark?: string };
        // an answer that ran out of time comes as «200 OK» with a remark and half of the objects
        if (j.remark?.includes('error')) throw new Error(j.remark.slice(0, 120));
        const found = parseOsm(layer, j);
        return { points: found, partial: found.length >= OSM_MAX };
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }
}
