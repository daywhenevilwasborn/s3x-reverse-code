import type { OsintPoint } from '../contract';
import type { Box } from '../layers';
import { getJson, isoOf, num, point, points, str, together, type FeedDeps, type Found } from './common';

const DAY = 86_400_000;
/** a disaster that ended longer ago than this is history, not the map of today */
const DISASTER_DAYS = 10;

export function parseQuakes(j: unknown): OsintPoint[] {
  type Quake = { id?: string; properties?: { mag?: number; place?: string; time?: number; url?: string; tsunami?: number; alert?: string }; geometry?: { coordinates?: number[] } };
  return points(
    ((j as { features?: Quake[] })?.features ?? []).map((f) => {
      const mag = num(f.properties?.mag);
      if (mag === null) return null;
      const [lon, lat, depth] = f.geometry?.coordinates ?? [];
      return point({
        id: `eq-${str(f.id)}`,
        lon,
        lat,
        title: str(f.properties?.place) || 'M ' + mag.toFixed(1),
        kind: f.properties?.tsunami ? 'tsunami' : 'quake',
        weight: (mag - 2) / 6,
        at: isoOf(f.properties?.time),
        url: str(f.properties?.url),
        facts: [['magnitude', mag.toFixed(1)], ['depth', num(depth) === null ? '' : `${Math.round(num(depth)!)} km`]],
      });
    }),
  );
}

export async function quakes(deps: FeedDeps): Promise<Found> {
  const base = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/';
  const { items, partial } = await together([getJson(deps, `${base}2.5_day.geojson`).then(parseQuakes), getJson(deps, `${base}4.5_week.geojson`).then(parseQuakes)]);
  return { points: [...new Map(items.map((p) => [p.id, p])).values()], partial };
}

const GDACS_KIND: Record<string, string> = { EQ: 'quake', TC: 'storm', FL: 'flood', VO: 'volcano', WF: 'fire', DR: 'drought' };

export function parseGdacs(j: unknown, now: number): OsintPoint[] {
  type Event = { geometry?: { type?: string; coordinates?: number[] }; properties?: Record<string, unknown> & { url?: { report?: string } } };
  const seen = new Set<string>();
  return points(
    ((j as { features?: Event[] })?.features ?? []).map((f) => {
      const p = f.properties ?? {};
      const id = `gd-${str(p['eventtype'])}${str(p['eventid'])}`;
      // the times are UTC without saying so
      const from = isoOf(`${str(p['fromdate'])}Z`);
      const to = isoOf(`${str(p['todate'])}Z`);
      if (f.geometry?.type !== 'Point' || seen.has(id) || !to || now - Date.parse(to) > DISASTER_DAYS * DAY) return null;
      seen.add(id);
      const red = str(p['alertlevel']).toLowerCase() === 'red';
      return point({
        id,
        lon: f.geometry.coordinates?.[0],
        lat: f.geometry.coordinates?.[1],
        title: str(p['name']) || str(p['description']),
        kind: GDACS_KIND[str(p['eventtype'])] ?? 'disaster',
        weight: red ? 1 : 0.65,
        at: from,
        url: str(p.url?.report),
        facts: [['level', red ? 'red' : 'orange'], ['country', str(p['country'])], ['since', from?.slice(0, 10)]],
      });
    }),
  );
}

const EONET_KIND: Record<string, string> = { wildfires: 'fire', severeStorms: 'storm', volcanoes: 'volcano', floods: 'flood', landslides: 'landslide', drought: 'drought', dustHaze: 'dust' };

export function parseEonet(j: unknown): OsintPoint[] {
  type Event = { id?: string; title?: string; link?: string; categories?: { id?: string }[]; sources?: { url?: string }[]; geometry?: { date?: string; type?: string; coordinates?: unknown; magnitudeValue?: number; magnitudeUnit?: string }[] };
  return points(
    ((j as { events?: Event[] })?.events ?? []).map((e) => {
      const kind = EONET_KIND[str(e.categories?.[0]?.id)];
      const g = e.geometry?.at(-1);
      // a fire the foresters lit themselves is no disaster
      if (/^prescribed fire/i.test(str(e.title))) return null;
      if (!kind || g?.type !== 'Point' || !Array.isArray(g.coordinates)) return null;
      const size = num(g.magnitudeValue);
      return point({
        id: `eo-${str(e.id)}`,
        lon: g.coordinates[0],
        lat: g.coordinates[1],
        title: str(e.title),
        kind,
        weight: 0.35,
        at: isoOf(g.date),
        url: str(e.sources?.[0]?.url) || str(e.link),
        facts: [['magnitude', size ? `${Math.round(size)} ${str(g.magnitudeUnit)}` : ''], ['since', e.geometry?.[0]?.date?.slice(0, 10)]],
      });
    }),
  );
}

export async function disasters(deps: FeedDeps): Promise<Found> {
  const now = deps.clock.now().getTime();
  const { items, partial } = await together([
    getJson(deps, 'https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ;TC;FL;VO;WF;DR&alertlevel=orange;red').then((j) => parseGdacs(j, now)),
    getJson(deps, 'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=30').then(parseEonet),
  ]);
  return { points: items, partial };
}

/** The last five minutes of the citizens' air sensors, one mark per place. */
export function parseSmog(j: unknown): OsintPoint[] {
  type Reading = { timestamp?: string; location?: { id?: number; latitude?: string; longitude?: string; indoor?: number; country?: string }; sensordatavalues?: { value_type?: string; value?: string }[] };
  const places = new Map<number, { r: Reading; fine: number[]; coarse: number[] }>();
  for (const r of Array.isArray(j) ? (j as Reading[]) : []) {
    const id = r.location?.id;
    if (!id || r.location?.indoor) continue;
    const value = (type: string) => num(r.sensordatavalues?.find((v) => v.value_type === type)?.value);
    const fine = value('P2');
    const coarse = value('P1');
    // a wet or broken sensor says 999.9
    if (fine === null || fine < 0 || fine > 900) continue;
    const p = places.get(id) ?? { r, fine: [], coarse: [] };
    p.fine.push(fine);
    if (coarse !== null && coarse >= 0 && coarse < 1900) p.coarse.push(coarse);
    places.set(id, p);
  }
  const mean = (a: number[]) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);
  return points(
    [...places].map(([id, p]) => {
      const fine = mean(p.fine)!;
      const coarse = mean(p.coarse);
      return point({
        id: `air-${id}`,
        lon: p.r.location?.longitude,
        lat: p.r.location?.latitude,
        title: '',
        // the steps of the European air quality index for PM2.5
        kind: fine <= 10 ? 'clean' : fine <= 25 ? 'fair' : fine <= 50 ? 'poor' : 'bad',
        weight: fine / 75,
        at: isoOf(`${str(p.r.timestamp).replace(' ', 'T')}Z`),
        url: `https://maps.sensor.community/#14/${p.r.location?.latitude}/${p.r.location?.longitude}`,
        facts: [['pm25', `${fine} µg/m³`], ['pm10', coarse === null ? '' : `${coarse} µg/m³`]],
      });
    }),
  );
}

export const smog = async (deps: FeedDeps, box: Box): Promise<Found> => ({
  points: parseSmog(await getJson(deps, `https://data.sensor.community/airrohr/v1/filter/box=${box[1]},${box[0]},${box[3]},${box[2]}`)),
});
