import type { OsintPoint } from '../contract';
import type { LayerId } from '../layers';
import { point, num } from '../feeds/common';
import { airKind } from '../feeds/earth';
import { airportList, datacenterList, fireList, smogList, type ListDeps } from '../feeds/lists';
import { radarList } from '../feeds/radars';
import { degrees, megawatts, osmBase, outputWord, speedLimit, type OsmLayer, type OsmLists } from '../feeds/osm';
import type { Columns } from './field';

/** The layers that are one list for the whole planet, and how a line of each list reads. */
export type ListId = Extract<LayerId, OsmLayer | 'airports' | 'fires' | 'smog'>;

export interface ListDef {
  /** its two places in the core: a new list is read into the free one while the old one still answers */
  slot: number;
  columns: Columns;
  /** a list shorter than this is a server in trouble, not the world */
  least: number;
  /** so many of the weightiest wear their own picture and name from afar */
  top: number;
  read: (deps: ListDeps, osm: OsmLists) => Promise<Uint8Array>;
  /** the picture, the colour and the word of a line */
  kind: (f: readonly string[]) => string;
  point: (f: readonly string[]) => OsintPoint | null;
}

const at = (weight = -1): Columns => ({ lat: 2, lon: 3, weight });
/** the name is the last field, and whatever the separator broke off it */
const tail = (f: readonly string[], from: number): string => f.slice(from).join(' ').trim();
const osm = (layer: OsmLayer) => (_: ListDeps, lists: OsmLists) => lists.read(layer);

/**
 * A webcam whose address is a picture can be looked at here; a page is opened in the browser. An address of bare numbers is
 * left out: that is somebody's device, not a place that meant to show it.
 */
export function openPicture(raw: string): string {
  try {
    const url = new URL(raw);
    return /\.(?:jpe?g|png|webp)$/i.test(url.pathname) && !/^[\d.]+$|^\[/.test(url.hostname) && !url.username && !raw.includes(';') ? url.href : '';
  } catch {
    return '';
  }
}

const hostOf = (raw: string): string => /^https?:\/\/(?:www\.)?([^/:?#]+)/.exec(raw)?.[1] ?? '';

/** the first address: people write two into one line */
const webcamUrl = (f: readonly string[]): string => f[4]!.split(/;\s*(?=https?:)/)[0]!.trim();
/** seen here at once, or on its owner's page */
const webcamKind = (f: readonly string[]): string => (openPicture(webcamUrl(f)) ? 'webcam' : 'webpage');

const camera = (f: readonly string[]): string => (f[4] === 'dome' ? 'dome' : f[4] === 'panning' ? 'panning' : 'fixed');

const SOURCES: Record<string, string> = { solar: 'solar', wind: 'wind', hydro: 'hydro', nuclear: 'nuclear', coal: 'coal', gas: 'gas', oil: 'oil', diesel: 'oil', biomass: 'bio', biogas: 'bio', waste: 'bio', geothermal: 'geothermal', battery: 'battery' };
const powerKind = (f: readonly string[]): string => (f[6] === 'substation' ? 'substation' : (SOURCES[f[5]!.split(';')[0]!] ?? 'plant'));

const AIRPORTS: Record<string, string> = { large_airport: 'airport', medium_airport: 'aerodrome', small_airport: 'strip', seaplane_base: 'seaplane', heliport: 'heliport' };

export const LISTS: Record<ListId, ListDef> = {
  cams: {
    slot: 0,
    columns: at(),
    least: 200_000,
    top: 0,
    read: osm('cams'),
    kind: camera,
    point: (f) => point({ ...osmBase(f), title: '', kind: camera(f), weight: 0.25, course: degrees(f[5] || f[6] || '') }),
  },
  plates: { slot: 1, columns: at(), least: 80_000, top: 0, read: osm('plates'), kind: () => 'alpr', point: (f) => point({ ...osmBase(f), title: '', kind: 'alpr', weight: 0.25, course: degrees(f[4] || f[5] || '') }) },
  masts: {
    slot: 2,
    columns: at(4),
    least: 250_000,
    top: 0,
    read: osm('masts'),
    kind: () => 'mast',
    point: (f) => {
      const h = num((f[4] ?? '').replace(/\s*m$/, ''));
      return point({ ...osmBase(f), title: '', kind: 'mast', weight: h ? 0.2 + h / 300 : 0.25, facts: [['height', h ? `${h} m` : '']] });
    },
  },
  power: {
    slot: 3,
    columns: { ...at(4), watts: true },
    least: 150_000,
    top: 45,
    read: osm('power'),
    kind: powerKind,
    point: (f) => {
      const mw = megawatts(f[4] ?? '');
      const volts = num((f[7] ?? '').split(';')[0]);
      const station = f[6] === 'substation';
      return point({ ...osmBase(f), title: tail(f, 8), kind: powerKind(f), weight: mw ? 0.3 + mw / 2500 : 0.25, facts: [['output', station ? (volts ? `${Math.round(volts / 1000)} kV` : '') : outputWord(mw)]] });
    },
  },
  bases: {
    slot: 4,
    columns: at(),
    least: 30_000,
    top: 0,
    read: osm('bases'),
    kind: (f) => (['airfield', 'naval_base', 'range', 'training_area'].includes(f[4]!) ? f[4]! : 'base'),
    point: (f) => point({ ...osmBase(f), title: tail(f, 5), kind: LISTS.bases.kind(f), weight: 0.4 }),
  },
  webcams: { slot: 5, columns: at(), least: 5000, top: 0, read: osm('webcams'), kind: webcamKind, point: (f) => point({ ...osmBase(f), title: tail(f, 5) || hostOf(f[4]!), kind: webcamKind(f), weight: 0.4, url: webcamUrl(f), image: openPicture(webcamUrl(f)) }) },
  radars: {
    slot: 10,
    columns: at(),
    least: 30_000,
    top: 0,
    read: radarList,
    kind: (f) => f[6] || 'radar',
    point: (f) => {
      const common = { ...osmBase(f), kind: LISTS.radars.kind(f), weight: 0.35, course: degrees(f[5] ?? '') };
      const limit = speedLimit(f[4] ?? '');
      if (f[0] !== 'pl') return point({ ...common, title: '', facts: [['limit', limit]] });
      const [place, street, road] = [f[7] ?? '', f[8] ?? '', f[9] ?? ''];
      const long = num(f[12]);
      return point({ ...common, url: 'https://www.canard.gitd.gov.pl/mapa', title: [place, street || road].filter(Boolean).join(', '), facts: [['limit', limit], ['stretch', long ? `${(long / 1000).toFixed(1)} km` : ''], ['city', [place, road].filter(Boolean).join(', ')], ['operator', 'GITD']] });
    },
  },
  datacenters: {
    slot: 6,
    columns: at(4),
    least: 2000,
    top: 40,
    read: datacenterList,
    kind: () => 'datacenter',
    point: (f) => {
      const nets = num(f[4]);
      const own = f[0] === 'fac';
      return point({ ...osmBase(f), ...(own ? { url: `https://www.peeringdb.com/fac/${f[1]}` } : {}), title: tail(f, 7), kind: 'datacenter', weight: 0.2 + (nets ?? 0) / 500, facts: [['operator', f[5]], ['city', f[6]], ['networks', nets || '']] });
    },
  },
  airports: {
    slot: 7,
    columns: at(4),
    least: 30_000,
    top: 60,
    read: airportList,
    kind: (f) => AIRPORTS[f[5]!] ?? 'strip',
    point: (f) => point({ id: `airport/${f[1]}`, lat: f[2], lon: f[3], title: tail(f, 9), kind: LISTS.airports.kind(f), weight: 0.2 + Number(f[4]) / 160, url: `https://ourairports.com/airports/${f[1]}/`, facts: [['code', f[6]], ['city', [f[7], f[8]].filter(Boolean).join(', ')]] }),
  },
  fires: {
    slot: 8,
    columns: at(4),
    least: 500,
    top: 0,
    read: fireList,
    kind: () => 'hotspot',
    point: (f) => point({ id: `fire/${f[1]}`, lat: f[2], lon: f[3], title: '', kind: 'hotspot', weight: 0.2 + Number(f[4]) / 400, at: f[6] ?? null, url: `https://firms.modaps.eosdis.nasa.gov/map/#d:24hrs;@${f[3]},${f[2]},10z`, facts: [['heat', `${Math.round(Number(f[4]))} MW`], ['sure', f[5]]] }),
  },
  smog: {
    slot: 9,
    columns: at(4),
    least: 500,
    top: 0,
    read: smogList,
    kind: (f) => airKind(Number(f[4])),
    point: (f) => point({ id: `air/${f[1]}`, lat: f[2], lon: f[3], title: '', kind: airKind(Number(f[4])), weight: Number(f[4]) / 75, at: f[6] || null, url: `https://maps.sensor.community/#14/${f[2]}/${f[3]}`, facts: [['pm25', `${f[4]} µg/m³`], ['pm10', f[5] ? `${f[5]} µg/m³` : '']] }),
  },
};

export const isList = (id: LayerId): id is ListId => id in LISTS;
/** The way a mark of a list covers: a stretch of road where the average speed is measured. */
export function stretchOf(id: ListId, f: readonly string[]): [number, number][][] {
  const [lat, lon] = [num(f[10]), num(f[11])];
  return id === 'radars' && f[0] === 'pl' && lat && lon ? [[[Number(f[3]), Number(f[2])], [lon, lat]]] : [];
}

/** the layers whose objects have a page of their own on OpenStreetMap */
export const onOsm = (id: ListId): id is ListId & OsmLayer => !['airports', 'fires', 'smog'].includes(id);
