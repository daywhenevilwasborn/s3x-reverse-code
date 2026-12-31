import type { AppContext } from '@main/core/context';
import { Breather } from '@main/core/breathe';
import { getBytes, getJson, getText, isoOf, num, str, type FeedDeps } from './common';
import { parseSmog } from './earth';
import { parseDatacenters } from './net';
import type { OsmLists } from './osm';

/** The world lists that do not come ready as lines: read here and written as lines of fields between `|`. */
export type ListDeps = FeedDeps & Pick<AppContext, 'clock'>;

const clean = (v: unknown): string => str(v).replace(/[|\r\n]+/g, ' ');
const lines = (rows: unknown[][]): Uint8Array => new TextEncoder().encode(rows.map((r) => `${r.map(clean).join('|')}\n`).join(''));

const COMMA = /(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g;
const BAR = /(?:^|\|)(?:"((?:[^"]|"")*)"|([^|]*))/g;
/** One line of a CSV file; a field may stand in quotes. The lists of the map divide their fields with `|`. */
export function csvLine(line: string, by: ',' | '|' = ','): string[] {
  if (!line.includes('"')) return line.split(by);
  return [...line.matchAll(by === ',' ? COMMA : BAR)].map((m) => (m[1] === undefined ? m[2]! : m[1].replace(/""/g, '"')));
}

/** Rows of a big CSV file, by the names in its first line; the event loop gets its turns between them. */
async function rowsOf(text: string, wanted: readonly string[], take: (row: string[]) => unknown[] | null): Promise<unknown[][]> {
  const all = text.split(/\r?\n/);
  const head = csvLine(all[0] ?? '');
  const at = wanted.map((w) => head.indexOf(w));
  if (at.includes(-1)) throw new Error(`the list has other columns: ${head.slice(0, 6).join(', ')}`);
  const out: unknown[][] = [];
  const rest = new Breather();
  for (let i = 1; i < all.length; i++) {
    if (i % 500 === 0) await rest.breathe();
    if (!all[i]) continue;
    const row = csvLine(all[i]!);
    const got = take(at.map((k) => row[k] ?? ''));
    if (got) out.push(got);
  }
  return out;
}

const FIELD_WEIGHT: Record<string, number> = { large_airport: 100, medium_airport: 30, small_airport: 5, seaplane_base: 3, heliport: 1 };

/** Airfields of the world (OurAirports, public domain): weight, kind, code, town, country, name. */
export async function airportList(deps: ListDeps): Promise<Uint8Array> {
  const text = await getText(deps, 'https://davidmegginson.github.io/ourairports-data/airports.csv', 40_000);
  return lines(
    await rowsOf(text, ['ident', 'type', 'name', 'latitude_deg', 'longitude_deg', 'iso_country', 'municipality', 'iata_code'], ([ident, type, name, lat, lon, country, town, iata]) => {
      const weight = FIELD_WEIGHT[type!];
      return weight ? ['airport', ident, lat, lon, weight, type, iata, town, country, name] : null;
    }),
  );
}

/** Heat seen from orbit during the last day (NASA FIRMS, VIIRS on NOAA-20 and NOAA-21): power, certainty, moment. */
export async function fireList(deps: ListDeps): Promise<Uint8Array> {
  const files = ['noaa-20-viirs-c2/csv/J1_VIIRS_C2_Global_24h.csv', 'noaa-21-viirs-c2/csv/J2_VIIRS_C2_Global_24h.csv'];
  const got = await Promise.allSettled(files.map((f) => getText(deps, `https://firms.modaps.eosdis.nasa.gov/data/active_fire/${f}`, 40_000)));
  const texts = got.flatMap((g) => (g.status === 'fulfilled' ? [g.value] : []));
  if (!texts.length) throw (got[0] as PromiseRejectedResult).reason;
  const rows: unknown[][] = [];
  for (const text of texts) {
    rows.push(
      ...(await rowsOf(text, ['latitude', 'longitude', 'acq_date', 'acq_time', 'confidence', 'frp', 'satellite'], ([lat, lon, date, time, sure, frp, eye]) =>
        // a weak spot is as often a hot roof or a flash of the sun
        sure === 'low' ? null : ['fire', `${eye}-${date}-${time}-${lat}-${lon}`, lat, lon, frp, sure, `${date}T${time!.padStart(4, '0').replace(/(..)(..)/, '$1:$2')}:00Z`],
      )),
    );
  }
  return lines(rows);
}

/** Citizens' air sensors, the last five minutes: PM2.5, PM10, moment. */
export async function smogList(deps: ListDeps): Promise<Uint8Array> {
  return lines(parseSmog(await getJson(deps, 'https://data.sensor.community/static/v2/data.dust.min.json', 30_000)).map((r) => ['air', r.id, r.lat, r.lon, r.fine, r.coarse ?? '', isoOf(r.at) ?? '']));
}

/** a building of one list that stands this close (degrees) to one of the other is the same building */
const SAME = 0.003;

/** Data centres: the exchange of networks knows who is inside, the map knows more buildings. Weight = networks inside. */
export async function datacenterList(deps: ListDeps, osm: OsmLists): Promise<Uint8Array> {
  const [exchange, map] = await Promise.allSettled([getJson(deps, 'https://www.peeringdb.com/api/fac?fields=id,name,city,country,latitude,longitude,net_count,org_name', 40_000).then(parseDatacenters), osm.read('datacenters')]);
  if (exchange.status === 'rejected' && map.status === 'rejected') throw exchange.reason;
  const known = exchange.status === 'fulfilled' ? exchange.value : [];
  const key = (lon: number, lat: number) => `${Math.round(lon / SAME)} ${Math.round(lat / SAME)}`;
  const taken = new Set(known.flatMap((d) => [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => key(d.lon + i * SAME, d.lat + j * SAME)))));
  const rows: unknown[][] = known.map((d) => ['fac', d.id, d.lat, d.lon, d.networks, d.org, d.city, d.name]);
  if (map.status === 'fulfilled') {
    for (const line of new TextDecoder().decode(map.value).split('\n')) {
      const [type, id, lat, lon, operator, ...name] = csvLine(line, '|');
      const [x, y] = [num(lon), num(lat)];
      if (x === null || y === null || taken.has(key(x, y))) continue;
      rows.push([type, id, lat, lon, '', operator, '', name.join(' ')]);
    }
  }
  return lines(rows);
}

/** The orbits of everything that flies and works (CelesTrak), as they come: one line a satellite. */
export async function orbitList(deps: ListDeps): Promise<Uint8Array> {
  const text = await getBytes(deps, 'https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=csv', 20_000_000, 40_000);
  if (!new TextDecoder().decode(text.subarray(0, 11)).startsWith('OBJECT_NAME')) throw new Error('celestrak.org: no list');
  return text;
}
