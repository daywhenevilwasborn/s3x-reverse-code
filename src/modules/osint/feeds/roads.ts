import type { AppContext } from '@main/core/context';
import { readCapped } from '@main/web/body';
import type { OsintPoint, Tile } from '../contract';
import { UA } from '../tiles';
import { getJson, isoOf, point, points, str, together, type FeedDeps, type Found } from './common';

/**
 * Road cameras the agencies themselves publish for drivers: London, California, Finland. Their pictures change every
 * few minutes; one is fetched only when its card is open.
 */

/** Sacramento, the Bay, Los Angeles, the Inland Empire, San Diego, Orange County */
const CALIFORNIA = [3, 4, 7, 8, 11, 12];

export function parseLondon(j: unknown): OsintPoint[] {
  const list = Array.isArray(j) ? (j as { id?: string; commonName?: string; lat?: number; lon?: number; additionalProperties?: { key?: string; value?: string }[] }[]) : [];
  return points(
    list.map((c) => {
      const prop = (key: string) => str(c.additionalProperties?.find((p) => p.key === key)?.value);
      if (prop('available') === 'false') return null;
      return point({ id: `tfl-${str(c.id)}`, lon: c.lon, lat: c.lat, title: str(c.commonName), kind: 'road', image: prop('imageUrl'), facts: [['direction', prop('view')], ['operator', 'Transport for London'], ['city', 'London']] });
    }),
  );
}

export function parseCalifornia(j: unknown, district: number): OsintPoint[] {
  type Row = { cctv?: { index?: string; inService?: string; location?: Record<string, string>; imageData?: { static?: { currentImageURL?: string } } } };
  const list = (j as { data?: Row[] })?.data ?? [];
  return points(
    list.map(({ cctv: c }) => {
      const at = c?.location ?? {};
      const image = str(c?.imageData?.static?.currentImageURL);
      if (!image || c?.inService !== 'true') return null;
      return point({ id: `ca-${district}-${str(c.index)}`, lon: at['longitude'], lat: at['latitude'], title: str(at['locationName']), kind: 'road', image, facts: [['direction', str(at['direction'])], ['operator', 'Caltrans'], ['city', str(at['nearbyPlace'])]] });
    }),
  );
}

export function parseFinland(j: unknown): OsintPoint[] {
  type Station = { geometry?: { coordinates?: number[] }; properties?: { id?: string; name?: string; dataUpdatedTime?: string; presets?: { id?: string; inCollection?: boolean }[] } };
  const list = (j as { features?: Station[] })?.features ?? [];
  return points(
    list.map((s) => {
      const preset = s.properties?.presets?.find((p) => p.inCollection);
      if (!preset?.id) return null;
      const [road, ...rest] = str(s.properties?.name).split('_');
      return point({
        id: `fi-${str(s.properties?.id)}`,
        lon: s.geometry?.coordinates?.[0],
        lat: s.geometry?.coordinates?.[1],
        title: `${rest.join(' ')} · ${road ?? ''}`,
        kind: 'road',
        at: isoOf(s.properties?.dataUpdatedTime),
        image: `https://weathercam.digitraffic.fi/${preset.id}.jpg`,
        facts: [['operator', 'Fintraffic'], ['country', 'FI']],
      });
    }),
  );
}

export async function roadCameras(deps: FeedDeps): Promise<Found> {
  const { items, partial } = await together([
    getJson(deps, 'https://api.tfl.gov.uk/Place/Type/JamCam', 30_000).then(parseLondon),
    getJson(deps, 'https://tie.digitraffic.fi/api/weathercam/v1/stations', 30_000).then(parseFinland),
    ...CALIFORNIA.map((d) => {
      const name = String(d).padStart(2, '0');
      return getJson(deps, `https://cwwp2.dot.ca.gov/data/d${d}/cctv/cctvStatusD${name}.json`, 45_000).then((j) => parseCalifornia(j, d));
    }),
  ]);
  return { points: items, partial };
}

/** Only these addresses may be asked for a picture: the screen names one, and nothing else on the internet opens by it. */
export function pictureAllowed(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.port) return false;
  if (url.hostname === 's3-eu-west-1.amazonaws.com') return url.pathname.startsWith('/jamcams.tfl.gov.uk/') && url.pathname.endsWith('.jpg');
  if (url.hostname === 'cwwp2.dot.ca.gov') return /^\/data\/d\d{1,2}\/cctv\/image\/.+\.jpg$/.test(url.pathname);
  return url.hostname === 'weathercam.digitraffic.fi' && /^\/C\d+\.jpg$/.test(url.pathname);
}

export async function cameraPicture(deps: Pick<AppContext, 'http'>, url: string): Promise<Tile | null> {
  if (!pictureAllowed(url)) return null;
  try {
    const res = await deps.http(url, { headers: { 'user-agent': UA }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.startsWith('image/')) return null;
    const { bytes, cut } = await readCapped(res, 4_000_000);
    const at = isoOf(res.headers.get('last-modified'));
    return cut ? null : { data: Buffer.from(bytes).toString('base64'), type, ...(at ? { at } : {}) };
  } catch {
    return null;
  }
}
