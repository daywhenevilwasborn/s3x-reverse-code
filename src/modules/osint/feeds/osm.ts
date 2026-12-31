import type { OsintPoint } from '../contract';
import type { LayerId } from '../layers';
import { getBytes, getJson, num, str, type FeedDeps, type point } from './common';

/** What people have put on OpenStreetMap, the whole planet at once: cameras, plate readers, masts, power, military grounds, webcams, speed cameras. */
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const LIST_BYTES = 80_000_000;
const LIST_MS = 150_000;
/** The servers are free and shared: one request at a time, with a pause after it. */
const PAUSE_MS = 1500;

export type OsmLayer = Extract<LayerId, 'cams' | 'plates' | 'masts' | 'power' | 'bases' | 'webcams' | 'datacenters' | 'radars'>;

/** the fields asked for after the four every line begins with (type, number, latitude, longitude), and the objects */
const LISTS: Record<OsmLayer, { fields: string[]; what: string[] }> = {
  cams: { fields: ['"camera:type"', '"camera:direction"', 'direction'], what: ['node["man_made"="surveillance"]["surveillance:type"!~"^(ALPR|gunshot_detector)$"]'] },
  plates: { fields: ['"camera:direction"', 'direction'], what: ['node["surveillance:type"="ALPR"]'] },
  masts: { fields: ['height'], what: ['nwr["tower:type"="communication"]', 'nwr["man_made"="communications_tower"]'] },
  power: { fields: ['"plant:output:electricity"', '"plant:source"', 'power', 'voltage', 'name'], what: ['nwr["power"="plant"]', 'nwr["power"="substation"]["voltage"~"^[1-9][0-9]{5}"]'] },
  bases: { fields: ['military', 'name'], what: ['nwr["military"~"^(airfield|base|naval_base|barracks|range|training_area)$"]', 'nwr["landuse"="military"]["name"]'] },
  webcams: { fields: ['"contact:webcam"', 'name'], what: ['nwr["contact:webcam"~"^https?://"]'] },
  radars: { fields: ['maxspeed', 'direction'], what: ['node["highway"="speed_camera"]'] },
  datacenters: { fields: ['operator', 'name'], what: ['nwr["telecom"="data_center"]'] },
};

export const osmQuery = (layer: OsmLayer): string =>
  `[out:csv(::type,::id,::lat,::lon,${LISTS[layer].fields.join(',')};false;"|")][timeout:140][maxsize:1500000000];(${LISTS[layer].what.map((w) => `${w};`).join('')});out center;`;

export class OsmLists {
  /** the end of the line of requests: the next one starts after it */
  private line: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: FeedDeps) {}

  /** The planet's list of one layer: lines of fields between `|`. */
  read(layer: OsmLayer): Promise<Uint8Array> {
    const turn = this.line.then(() => this.ask(layer));
    this.line = turn.catch(() => undefined).then(() => this.deps.clock.wait(PAUSE_MS));
    return turn;
  }

  private async ask(layer: OsmLayer): Promise<Uint8Array> {
    const body = `data=${encodeURIComponent(osmQuery(layer))}`;
    let last: unknown = null;
    for (const server of SERVERS) {
      try {
        const text = await getBytes(this.deps, server, LIST_BYTES, LIST_MS, { method: 'POST', body });
        // a server in trouble answers with a page of words
        if (!/^(?:node|way|relation)\|/.test(new TextDecoder().decode(text.subarray(0, 40)))) throw new Error(`${new URL(server).hostname}: no list`);
        return text;
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }
}

const COMPASS: Record<string, number> = { N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5, S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5 };

/** «45», «NE» or «30;210» (the first one counts) as degrees. */
export function degrees(raw: string): number | null {
  const first = raw.split(/[;,-]/)[0]!.trim();
  const n = COMPASS[first.toUpperCase()] ?? num(first);
  return n === null || n === undefined ? null : ((n % 360) + 360) % 360;
}

/** «50» is kilometres an hour, «35 mph» says it itself; words («signals») are no limit. */
export const speedLimit = (raw: string): string => (/^\d{1,3}$/.test(raw) ? `${raw} km/h` : /^\d{1,3} mph$/.test(raw) ? raw : '');

/** «12 MW» or «12000 kW» as megawatts; a number without a unit says nothing (some mean watts, some megawatts). */
export function megawatts(raw: string): number | null {
  const m = /^([\d.,]+)\s*(GW|MW|kW|W)(?!h)/i.exec(raw.trim());
  const n = m ? num(m[1]!.replace(',', '.')) : null;
  if (n === null) return null;
  const unit = m![2]!.toUpperCase();
  return unit === 'GW' ? n * 1000 : unit === 'MW' ? n : unit === 'KW' ? n / 1000 : n / 1e6;
}
export const outputWord = (mw: number | null): string => (mw && mw >= 0.1 ? `${mw >= 10 ? Math.round(mw) : Math.round(mw * 10) / 10} MW` : '');

type Facts = NonNullable<Parameters<typeof point>[0]['facts']>;

/** What the object's own page says beyond its line in the list. */
export function osmFacts(layer: OsmLayer, t: Record<string, string>): Facts {
  // a camera on someone's own house may name its owner: people are not what this section is about
  const operator = t['operator:type'] === 'private' ? '' : str(t['operator']);
  switch (layer) {
    case 'cams':
    case 'plates':
      return [['operator', operator], ['zone', str(t['surveillance:zone']) || str(t['surveillance'])], ['mount', str(t['camera:mount'])], ['height', t['height'] ? `${str(t['height'])} m` : ''], ['maker', str(t['manufacturer'] ?? t['brand'])]];
    case 'masts': {
      const nets = Object.keys(t).filter((k) => k.startsWith('communication:') && t[k] !== 'no').map((k) => k.slice(14).replace(/_/g, ' '));
      return [['operator', operator], ['signal', nets.slice(0, 5).join(', ')]];
    }
    case 'power':
      return [['operator', operator], ['since', str(t['start_date'])]];
    default:
      return [['operator', operator]];
  }
}

/** The tags of one object, asked when its card is open; null when the map does not answer. */
export async function osmTags(deps: FeedDeps, element: string): Promise<Record<string, string> | null> {
  if (!/^(?:node|way|relation)\/\d+$/.test(element)) return null;
  try {
    const j = (await getJson(deps, `https://api.openstreetmap.org/api/0.6/${element}.json`, 8000)) as { elements?: { tags?: Record<string, string> }[] };
    return j.elements?.[0]?.tags ?? null;
  } catch {
    return null;
  }
}

/** The part of a point every line of OpenStreetMap gives. */
export const osmBase = (f: readonly string[]): Pick<OsintPoint, 'id' | 'url'> & { lat: string | undefined; lon: string | undefined } => ({
  id: `${f[0]}/${f[1]}`,
  lat: f[2],
  lon: f[3],
  url: `https://www.openstreetmap.org/${f[0]}/${f[1]}`,
});
