import type { OsintLine, OsintPoint } from '../contract';
import { countryPoint } from '../countries';
import { getJson, isoOf, num, point, points, str, together, type FeedDeps, type Found } from './common';

/** The internet as things on the ground: where it fails, the cables on the sea floor, the buildings it lives in. */

const SIGNALS: Record<string, string> = { bgp: 'BGP', 'merit-nt': 'telescope', 'ping-slash24': 'ping' };

/** IODA's outages of the last two days, one mark per country, the signals that saw it side by side. */
export function parseOutages(j: unknown): OsintPoint[] {
  type Event = { location?: string; location_name?: string; start?: number; duration?: number; datasource?: string; score?: number };
  const byCountry = new Map<string, Event[]>();
  for (const e of (j as { data?: Event[] })?.data ?? []) {
    const code = /^country\/([A-Z]{2})$/.exec(str(e.location))?.[1];
    if (code) byCountry.set(code, [...(byCountry.get(code) ?? []), e]);
  }
  return points(
    [...byCountry].map(([code, events]) => {
      const at = countryPoint(code);
      const worst = events.reduce((a, b) => ((num(b.score) ?? 0) > (num(a.score) ?? 0) ? b : a));
      const score = num(worst.score) ?? 0;
      const seen = [...new Set(events.map((e) => SIGNALS[str(e.datasource)] ?? str(e.datasource)))];
      const hours = (num(worst.duration) ?? 0) / 3600;
      return point({
        id: `io-${code}`,
        lon: at?.[0],
        lat: at?.[1],
        title: str(worst.location_name) || code,
        kind: 'outage',
        // the score runs over seven orders of magnitude; two signals that agree are worth more than one
        weight: Math.log10(Math.max(1, score)) / 8 + (seen.length > 1 ? 0.2 : 0),
        at: isoOf(worst.start),
        url: `https://ioda.inetintel.cc.gatech.edu/country/${code}`,
        facts: [['signal', seen.join(', ')], ['lasted', hours >= 1 ? `${Math.round(hours)} h` : `${Math.max(1, Math.round(hours * 60))} min`]],
      });
    }),
  );
}

export async function outages(deps: FeedDeps): Promise<Found> {
  const now = Math.floor(deps.clock.now().getTime() / 1000);
  return { points: parseOutages(await getJson(deps, `https://api.ioda.inetintel.cc.gatech.edu/v2/outages/events?from=${now - 2 * 86_400}&until=${now}&entityType=country&limit=400`)) };
}

export function parseCables(j: unknown): OsintLine[] {
  type Cable = { properties?: { id?: string; name?: string; color?: string }; geometry?: { type?: string; coordinates?: number[][][] } };
  return ((j as { features?: Cable[] })?.features ?? []).flatMap((f, i) => {
    if (f.geometry?.type !== 'MultiLineString') return [];
    const parts = (f.geometry.coordinates ?? []).map((line) => line.map(([lon, lat]) => [Math.round(lon! * 100) / 100, Math.round(lat! * 100) / 100] as [number, number]));
    const color = str(f.properties?.color);
    return [{ id: `cable-${str(f.properties?.id)}-${i}`, title: str(f.properties?.name), color: /^#[0-9a-f]{6}$/i.test(color) ? color : '#939597', parts }];
  });
}

export function parseLandings(j: unknown): OsintPoint[] {
  type Landing = { properties?: { id?: string; name?: string }; geometry?: { coordinates?: number[] } };
  return points(
    ((j as { features?: Landing[] })?.features ?? []).map((f) =>
      point({ id: `land-${str(f.properties?.id)}`, lon: f.geometry?.coordinates?.[0], lat: f.geometry?.coordinates?.[1], title: str(f.properties?.name), kind: 'landing', weight: 0.15, url: `https://www.submarinecablemap.com/landing-point/${str(f.properties?.id)}` }),
    ),
  );
}

export async function cables(deps: FeedDeps): Promise<Found> {
  const base = 'https://www.submarinecablemap.com/api/v3/';
  const [lines, landings] = await Promise.all([
    getJson(deps, `${base}cable/cable-geo.json`).then(parseCables),
    getJson(deps, `${base}landing-point/landing-point-geo.json`)
      .then(parseLandings)
      .catch(() => null),
  ]);
  return { lines, points: landings ?? [], partial: landings === null };
}

export function parseDatacenters(j: unknown): OsintPoint[] {
  type Fac = { id?: number; name?: string; org_name?: string; net_count?: number; city?: string; country?: string; latitude?: number | null; longitude?: number | null };
  return points(
    ((j as { data?: Fac[] })?.data ?? []).map((f) => {
      const nets = num(f.net_count) ?? 0;
      return point({
        id: `dc-${f.id}`,
        lon: f.longitude,
        lat: f.latitude,
        title: str(f.name),
        kind: 'datacenter',
        weight: 0.2 + nets / 500,
        url: `https://www.peeringdb.com/fac/${f.id}`,
        facts: [['operator', str(f.org_name)], ['city', [str(f.city), str(f.country)].filter(Boolean).join(', ')], ['networks', nets || '']],
      });
    }),
  );
}

export async function datacenters(deps: FeedDeps): Promise<Found> {
  const { items, partial } = await together([getJson(deps, 'https://www.peeringdb.com/api/fac?fields=id,name,city,country,latitude,longitude,net_count,org_name', 40_000).then(parseDatacenters)]);
  return { points: items, partial };
}
