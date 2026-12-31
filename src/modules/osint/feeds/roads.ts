import type { AppContext } from '@main/core/context';
import { readCapped } from '@main/web/body';
import type { OsintPoint, Tile } from '../contract';
import { getJson, getText, isoOf, num, point, points, str, together, UA, type FeedDeps, type Found } from './common';
import { videoAllowed } from './live';
import { MORE_PICTURES, moreCameras } from './roads-more';

/**
 * Road cameras the agencies themselves publish for drivers: London, Iowa, Delaware, California, Finland, Spain, Iceland,
 * Hong Kong, New Zealand, New South Wales, and those of `roads-more.ts`. Pictures change every few minutes, and three of them give video; both are
 * fetched only while somebody looks.
 */

/** Sacramento, the Bay, Los Angeles, the Inland Empire, San Diego, Orange County */
const CALIFORNIA = [3, 4, 7, 8, 11, 12];

export function parseLondon(j: unknown): OsintPoint[] {
  const list = Array.isArray(j) ? (j as { id?: string; commonName?: string; lat?: number; lon?: number; additionalProperties?: { key?: string; value?: string }[] }[]) : [];
  return points(
    list.map((c) => {
      const prop = (key: string) => str(c.additionalProperties?.find((p) => p.key === key)?.value);
      if (prop('available') === 'false') return null;
      return point({ id: `tfl-${str(c.id)}`, lon: c.lon, lat: c.lat, title: str(c.commonName), kind: 'road', image: prop('imageUrl'), video: prop('videoUrl'), facts: [['direction', prop('view')], ['operator', 'Transport for London'], ['city', 'London']] });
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

/** Traffic, weather and rest area cameras of Iowa; half of them with a live stream. */
export function parseIowa(j: unknown): OsintPoint[] {
  type Row = { attributes?: { FID?: number; Desc_?: string; ImageURL?: string; VideoURL?: string | null; latitude?: number; longitude?: number } };
  return points(
    ((j as { features?: Row[] })?.features ?? []).map(({ attributes: c }) =>
      point({ id: `ia-${str(c?.FID)}`, lon: c?.longitude, lat: c?.latitude, title: str(c?.Desc_), kind: 'road', image: str(c?.ImageURL), video: str(c?.VideoURL), facts: [['operator', 'Iowa DOT'], ['city', 'Iowa, US']] }),
    ),
  );
}

export function parseDelaware(j: unknown): OsintPoint[] {
  type Row = { id?: string; title?: string; county?: string; lat?: number; lon?: number; enabled?: boolean; status?: string; urls?: { m3u8s?: string } };
  return points(
    ((j as { videoCameras?: Row[] })?.videoCameras ?? []).map((c) =>
      c.enabled && c.status === 'Active' ? point({ id: `dlw-${str(c.id)}`, lon: c.lon, lat: c.lat, title: str(c.title), kind: 'road', video: str(c.urls?.m3u8s), facts: [['operator', 'DelDOT'], ['city', [str(c.county), 'Delaware, US'].filter(Boolean).join(', ')]] }) : null,
    ),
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

/** The words of an XML element by its name, whatever its prefix; '' when it is not there. */
const inside = (xml: string, name: string): string =>
  (new RegExp(`<(?:\\w+:)?${name}(?: [^>]*)?>([^<]*)<`).exec(xml)?.[1] ?? '').trim().replace(/&amp;/g, '&').replace(/&(?:#39|apos);/g, "'").replace(/&quot;/g, '"');
const elements = (xml: string, name: string): string[] => xml.match(new RegExp(`<(?:\\w+:)?${name}[ >][\\s\\S]*?</(?:\\w+:)?${name}>`, 'g')) ?? [];

/** DATEX II of the Spanish traffic directorate. */
export function parseSpain(xml: string): OsintPoint[] {
  return points(
    elements(xml, 'device').map((d) => {
      const image = inside(d, 'deviceUrl');
      const [road, km] = [inside(d, 'roadName'), num(inside(d, 'kilometerPoint'))];
      if (!image) return null;
      return point({ id: `es-${/\bid="(\d+)"/.exec(d)?.[1] ?? image}`, lon: inside(d, 'longitude'), lat: inside(d, 'latitude'), title: [road, km === null ? '' : `km ${km}`].filter(Boolean).join(' · '), kind: 'road', image, facts: [['direction', inside(d, 'roadDestination')], ['operator', 'DGT'], ['city', inside(d, 'province')], ['country', 'ES']] });
    }),
  );
}

export function parseNewZealand(j: unknown): OsintPoint[] {
  type Row = { id?: number; name?: string; description?: string; imageUrl?: string; latitude?: number; longitude?: number; offline?: boolean; underMaintenance?: boolean; region?: { name?: string } };
  const list = (j as { response?: { camera?: Row[] } } | null)?.response?.camera;
  return points(
    (Array.isArray(list) ? list : []).map((c) =>
      c.offline || c.underMaintenance ? null : point({ id: `nz-${str(c.id)}`, lon: c.longitude, lat: c.latitude, title: str(c.name).trim() || str(c.description), kind: 'road', image: `https://trafficnz.info${str(c.imageUrl)}`, facts: [['direction', str(c.description)], ['operator', 'NZ Transport Agency'], ['city', str(c.region?.name)], ['country', 'NZ']] }),
    ),
  );
}

export function parseHongKong(xml: string): OsintPoint[] {
  return points(
    elements(xml, 'image').map((c) => point({ id: `hk-${inside(c, 'key')}`, lon: inside(c, 'longitude'), lat: inside(c, 'latitude'), title: inside(c, 'description').replace(/ \[\w+\]$/, ''), kind: 'road', image: inside(c, 'url'), facts: [['operator', 'Transport Department'], ['city', [inside(c, 'district'), 'Hong Kong'].filter(Boolean).join(', ')]] })),
  );
}

export function parseIceland(j: unknown): OsintPoint[] {
  type Row = { Maelist_nr?: number; Myndavel?: string; Vegheiti?: string; Skyring?: string; Slod?: string; Breidd?: number; Lengd?: number };
  return points((Array.isArray(j) ? (j as Row[]) : []).map((c) => point({ id: `is-${str(c.Slod).split('/').at(-1)}`, lon: c.Lengd, lat: c.Breidd, title: `${str(c.Myndavel)} · ${str(c.Vegheiti)}`, kind: 'road', image: str(c.Slod), facts: [['direction', str(c.Skyring)], ['operator', 'Vegagerðin'], ['country', 'IS']] })));
}

export function parseSydney(j: unknown): OsintPoint[] {
  type Row = { id?: string; eventType?: string; geometry?: { coordinates?: number[] }; properties?: { title?: string; view?: string; href?: string } };
  return points(
    (Array.isArray(j) ? (j as Row[]) : []).map((c) =>
      c.eventType === 'liveCams' ? point({ id: `au-${str(c.id)}`, lon: c.geometry?.coordinates?.[0], lat: c.geometry?.coordinates?.[1], title: str(c.properties?.title), kind: 'road', image: str(c.properties?.href), facts: [['direction', str(c.properties?.view)], ['operator', 'Transport for NSW'], ['country', 'AU']] }) : null,
    ),
  );
}

/** An agency with no cameras at all has changed the form of its list: that is a silence, and is told as one. */
function notEmpty(list: OsintPoint[]): OsintPoint[] {
  if (!list.length) throw new Error('a list of cameras without cameras');
  return list;
}

/** whose list a camera is in: an agency's, California's by its districts */
const listOf = (id: string): string => /^(?:ca-\d+|\w+)/.exec(id)?.[0] ?? '';

/** `before`: the cameras known so far. Of two dozen agencies one is nearly always silent, and its cameras stay as they were. */
export async function roadCameras(deps: FeedDeps, before: OsintPoint[] = []): Promise<Found> {
  const { items, partial } = await together([
    getJson(deps, 'https://api.tfl.gov.uk/Place/Type/JamCam', 30_000).then(parseLondon),
    getJson(deps, 'https://services.arcgis.com/8lRhdTsQyJpO52F1/arcgis/rest/services/Traffic_Cameras_View/FeatureServer/0/query?where=1%3D1&outFields=FID,Desc_,ImageURL,VideoURL,latitude,longitude&returnGeometry=false&resultRecordCount=2000&f=json', 30_000).then(parseIowa),
    getJson(deps, 'https://tmc.deldot.gov/json/videocamera.json', 30_000).then(parseDelaware),
    getJson(deps, 'https://tie.digitraffic.fi/api/weathercam/v1/stations', 30_000).then(parseFinland),
    getText(deps, 'https://nap.dgt.es/datex2/v3/dgt/DevicePublication/camaras_datex2_v36.xml', 30_000).then(parseSpain),
    // it answers in the form that is asked for: with JSON to us, with XML to a browser
    getJson(deps, 'https://trafficnz.info/service/traffic/rest/4/cameras/all', 40_000).then(parseNewZealand),
    getText(deps, 'https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.xml', 30_000).then(parseHongKong),
    getJson(deps, 'https://gagnaveita.vegagerdin.is/api/vefmyndavelar2014_1', 30_000).then(parseIceland),
    getJson(deps, 'https://www.livetraffic.com/datajson/all-feeds-web.json', 30_000).then(parseSydney),
    ...CALIFORNIA.map((d) => {
      const name = String(d).padStart(2, '0');
      return getJson(deps, `https://cwwp2.dot.ca.gov/data/d${d}/cctv/cctvStatusD${name}.json`, 45_000).then((j) => parseCalifornia(j, d));
    }),
    ...moreCameras(deps),
  ].map((list) => list.then(notEmpty)));
  // what an agency names beside its own known addresses is not opened later, so it is not promised either;
  // the owners of South Tyrol's cameras are many, and their pictures are opened as a webcam's: only as the list names them
  const sound = items.map(({ video, ...p }): OsintPoint => ({ ...p, image: pictureAllowed(p.image) || p.id.startsWith('bz-') ? p.image : '', ...(video && videoAllowed(video) ? { video } : {}) }));
  const now = sound.filter((p) => p.image || p.video);
  const heard = new Set(now.map((p) => listOf(p.id)));
  return { points: partial ? [...now, ...before.filter((p) => !heard.has(listOf(p.id)))] : now, partial };
}

/** where each agency keeps its pictures, and nothing beside them */
const PICTURES: Record<string, RegExp> = {
  's3-eu-west-1.amazonaws.com': /^\/jamcams\.tfl\.gov\.uk\/.+\.jpg$/,
  'atmsqf.iowadot.gov': /^\/snapshots\/public\/[\w./ %-]+\.jpe?g$/i,
  'cwwp2.dot.ca.gov': /^\/data\/d\d{1,2}\/cctv\/image\/.+\.jpg$/,
  'weathercam.digitraffic.fi': /^\/C\d+\.jpg$/,
  'etraffic.dgt.es': /^\/camarasEtraffic\/\d+\.jpg$/,
  'trafficnz.info': /^\/camera\/\d+\.jpg$/,
  'tdcctv.data.one.gov.hk': /^\/\w+\.JPG$/,
  'www.vegagerdin.is': /^\/vgdata\/vefmyndavelar\/[\w-]+\.jpg$/,
  'webcams.transport.nsw.gov.au': /^\/livetraffic-webcams\/cameras\/[\w.-]+\.jpeg$/,
  ...MORE_PICTURES,
};

/** Only these addresses may be asked for a picture: the screen names one, and nothing else on the internet opens by it. */
export function pictureAllowed(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.port) return false;
  return PICTURES[url.hostname]?.test(url.pathname) ?? false;
}

/** A picture older than this is the last one of a camera that was switched off, or a sign saying so: nothing is shown instead. */
const OLD_MS = 24 * 3_600_000;
export const staleShot = (at: string | null, now: Date): boolean => at !== null && now.getTime() - Date.parse(at) > OLD_MS;

export async function cameraPicture(deps: Pick<AppContext, 'http' | 'clock'>, url: string): Promise<Tile | null> {
  if (!pictureAllowed(url)) return null;
  try {
    const res = await deps.http(url, { headers: { 'user-agent': UA }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.startsWith('image/')) return null;
    const { bytes, cut } = await readCapped(res, 4_000_000);
    const at = isoOf(res.headers.get('last-modified'));
    return cut || staleShot(at, deps.clock.now()) ? null : { data: Buffer.from(bytes).toString('base64'), type, ...(at ? { at } : {}) };
  } catch {
    return null;
  }
}
