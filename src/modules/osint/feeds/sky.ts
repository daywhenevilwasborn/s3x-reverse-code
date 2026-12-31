import type { WorldLive } from '@modules/pulse/contract';
import type { OsintPoint } from '../contract';
import type { Box } from '../layers';
import { getJson, isoOf, num, point, points, str, type FeedDeps, type Found } from './common';

const KNOT = 0.514444;
/** adsb.lol answers for a circle of at most 250 nautical miles */
export const AIR_MILES = 250;

interface Craft {
  hex?: string;
  flight?: string;
  r?: string;
  t?: string;
  alt_baro?: number | string;
  gs?: number;
  track?: number;
  true_heading?: number;
  lat?: number;
  lon?: number;
  seen_pos?: number;
  emergency?: string;
  dbFlags?: number;
}

/** The aircraft of an adsb.lol answer; the military ones carry the first bit of `dbFlags`. */
export function parseCraft(j: unknown, now: number, military: boolean): OsintPoint[] {
  const list = (j as { ac?: Craft[] })?.ac ?? [];
  return points(
    list.map((a) => {
      const flight = str(a.flight);
      const ground = a.alt_baro === 'ground';
      const alarm = str(a.emergency) !== '' && a.emergency !== 'none';
      const feet = num(a.alt_baro);
      return point({
        id: `ac-${str(a.hex)}`,
        lon: a.lon,
        lat: a.lat,
        title: flight || str(a.r) || str(a.hex).toUpperCase(),
        kind: alarm ? 'emergency' : military || ((num(a.dbFlags) ?? 0) & 1) === 1 ? 'military' : ground ? 'ground' : 'airliner',
        weight: alarm ? 1 : 0.4,
        at: new Date(now - Math.round((num(a.seen_pos) ?? 0) * 1000)).toISOString(),
        course: num(a.track) ?? num(a.true_heading),
        speed: ground ? 0 : (num(a.gs) ?? 0) * KNOT,
        url: a.hex ? `https://globe.adsb.lol/?icao=${encodeURIComponent(str(a.hex))}` : '',
        facts: [
          ['aircraft', str(a.t)],
          ['registration', str(a.r)],
          ['altitude', feet === null ? null : `${Math.round((feet * 0.3048) / 10) * 10} m`],
          ['speed', num(a.gs) === null ? null : `${Math.round(num(a.gs)! * 1.852)} km/h`],
          ['course', num(a.track) === null ? null : `${Math.round(num(a.track)!)}°`],
          ['status', alarm ? str(a.emergency) : ''],
        ],
      });
    }),
  );
}

/** The circle that covers the view, at most as wide as the source answers. */
export function airCircle(box: Box): { lat: number; lon: number; miles: number } {
  const lat = (box[1] + box[3]) / 2;
  const lon = (box[0] + box[2]) / 2;
  const dy = ((box[3] - box[1]) / 2) * 60;
  const dx = ((box[2] - box[0]) / 2) * 60 * Math.cos((lat * Math.PI) / 180);
  return { lat: Math.round(lat * 10) / 10, lon: Math.round(lon * 10) / 10, miles: Math.max(10, Math.min(AIR_MILES, Math.ceil(Math.hypot(dx, dy)))) };
}

export async function airNear(deps: FeedDeps, box: Box): Promise<Found> {
  const c = airCircle(box);
  const j = await getJson(deps, `https://api.adsb.lol/v2/lat/${c.lat}/lon/${c.lon}/dist/${c.miles}`, 12_000);
  return { points: parseCraft(j, deps.clock.now().getTime(), false), partial: c.miles === AIR_MILES };
}

export async function military(deps: FeedDeps): Promise<Found> {
  return { points: parseCraft(await getJson(deps, 'https://api.adsb.lol/v2/mil', 15_000), deps.clock.now().getTime(), true) };
}

/** The whole sky as Pulse last saw it (one snapshot of OpenSky every 16 minutes), for a view too wide to ask live. */
export function airWorld(live: WorldLive): Found {
  const { at, list, calls } = live.planes;
  const seen = new Date(at).toISOString();
  const out: (OsintPoint | null)[] = [];
  for (let i = 0; i * 6 < list.length; i += 1) {
    const [lon, lat, course, speed, alt, own] = list.slice(i * 6, i * 6 + 6) as [number, number, number, number, number, number];
    const title = calls[i] || '—';
    out.push(
      point({
        id: `sky-${i}`,
        lon,
        lat,
        title,
        kind: own ? 'private' : 'airliner',
        weight: 0.25,
        at: seen,
        course,
        speed,
        facts: [
          ['altitude', alt ? `${Math.round(alt / 10) * 10} m` : ''],
          ['speed', speed ? `${Math.round(speed * 3.6)} km/h` : ''],
          ['course', `${course}°`],
        ],
      }),
    );
  }
  return { points: points(out) };
}

const SHIP_KINDS = ['vessel', 'tanker', 'cargo', 'passenger', 'fishing'] as const;

/** The vessels Pulse hears: the Baltic always, the world's straits once its key is there. */
export function ships(live: WorldLive): Found {
  const out: (OsintPoint | null)[] = [];
  for (let i = 0; i * 6 < live.ships.length; i += 1) {
    const [lon, lat, knots, course, kind, age] = live.ships.slice(i * 6, i * 6 + 6) as [number, number, number, number, number, number];
    const title = live.shipNames[i] ?? '';
    out.push(
      point({
        id: `ship-${title}-${i}`,
        lon,
        lat,
        title,
        kind: SHIP_KINDS[kind] ?? 'vessel',
        weight: 0.3,
        at: new Date(live.now - age * 1000).toISOString(),
        course,
        speed: knots > 0.4 ? knots * KNOT : 0,
        facts: [
          ['speed', `${Math.round(knots * 1.852)} km/h`],
          ['course', `${course}°`],
        ],
      }),
    );
  }
  return { points: points(out), partial: !live.shipsFrom.world };
}

/** the drawn path moves slowly: asked again this often, while the station itself is asked every few seconds */
const PATH_MS = 8 * 60_000;

/** The International Space Station: where it is, half an orbit behind it and one ahead. */
export class StationFeed {
  private path: { at: number; parts: [number, number][][] } | null = null;

  constructor(private readonly deps: FeedDeps) {}

  async read(): Promise<Found> {
    const now = this.deps.clock.now().getTime();
    const h = (await getJson(this.deps, 'https://api.wheretheiss.at/v1/satellites/25544', 12_000)) as { latitude?: number; longitude?: number; altitude?: number; velocity?: number; timestamp?: number };
    if (!this.path || now - this.path.at > PATH_MS) {
      const parts = await this.track(now).catch(() => null);
      if (parts) this.path = { at: now, parts };
    }
    const altitude = num(h.altitude);
    const velocity = num(h.velocity);
    return {
      points: points([
        point({
          id: 'iss',
          lon: h.longitude,
          lat: h.latitude,
          title: 'ISS',
          kind: 'station',
          weight: 1,
          at: isoOf(h.timestamp),
          url: 'https://spotthestation.nasa.gov',
          facts: [
            ['orbit', altitude === null ? '' : `${Math.round(altitude)} km`],
            ['speed', velocity === null ? '' : `${Math.round(velocity)} km/h`],
          ],
        }),
      ]),
      lines: this.path?.parts.length ? [{ id: 'iss-path', title: 'ISS', color: '#f4f7fa', parts: this.path.parts }] : [],
    };
  }

  /** Ten positions at most per request, one request a second: thirty points, four and a half minutes apart. */
  private async track(now: number): Promise<[number, number][][]> {
    const path: [number, number][] = [];
    for (let part = 0; part < 3; part += 1) {
      if (part) await this.deps.clock.wait(1100);
      const times = Array.from({ length: 10 }, (_, i) => Math.floor(now / 1000) - 2700 + (part * 10 + i) * 270).join(',');
      const got = await getJson(this.deps, `https://api.wheretheiss.at/v1/satellites/25544/positions?timestamps=${times}`, 12_000);
      for (const p of Array.isArray(got) ? (got as { longitude?: number; latitude?: number }[]) : []) {
        const lon = num(p.longitude);
        const lat = num(p.latitude);
        if (lon !== null && lat !== null) path.push([lon, lat]);
      }
    }
    return splitAtDateLine(smooth(path));
  }
}

/** Points between the asked ones along the great circle, so the path bends the way the orbit does. */
export function smooth(path: readonly (readonly [number, number])[], steps = 8): [number, number][] {
  const rad = Math.PI / 180;
  const vec = ([lon, lat]: readonly [number, number]) => [Math.cos(lat * rad) * Math.cos(lon * rad), Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad)] as const;
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < path.length; i += 1) {
    const a = vec(path[i]!);
    const b = vec(path[i + 1]!);
    for (let s = 0; s < steps; s += 1) {
      const t = s / steps;
      const [x, y, z] = [0, 1, 2].map((k) => a[k]! * (1 - t) + b[k]! * t) as [number, number, number];
      out.push([Math.atan2(y, x) / rad, Math.atan2(z, Math.hypot(x, y)) / rad]);
    }
  }
  if (path.length) out.push([...path.at(-1)!]);
  return out;
}

/** A path that crosses the 180th meridian is cut there, or it would be drawn across the whole map. */
export function splitAtDateLine(path: readonly (readonly [number, number])[]): [number, number][][] {
  const parts: [number, number][][] = [[]];
  let last: readonly [number, number] | null = null;
  for (const p of path) {
    if (last && Math.abs(p[0] - last[0]) > 180) parts.push([]);
    parts.at(-1)!.push([p[0], p[1]]);
    last = p;
  }
  return parts.filter((part) => part.length > 1);
}
