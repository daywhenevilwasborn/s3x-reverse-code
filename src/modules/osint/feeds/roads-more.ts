import type { OsintPoint } from '../contract';
import { openPicture } from '../world/lists';
import { getJson, getText, point, points, str, type FeedDeps } from './common';

/**
 * More agencies and towns that publish their cameras without a key: Washington, Oregon, Seattle and Austin in the USA,
 * British Columbia, Calgary and Toronto in Canada, Lithuania, South Tyrol. All of them give a picture every few minutes.
 */

type Json = Record<string, unknown>;
const rows = <T>(j: unknown, key = ''): T[] => {
  const list = key ? (j as Json | null)?.[key] : j;
  return Array.isArray(list) ? (list as T[]) : [];
};
const last = (path: string): string => path.split('/').at(-1) ?? '';

export function parseWashington(j: unknown): OsintPoint[] {
  type Row = { attributes?: { OBJECTID?: number; CameraTitle?: string; ImageURL?: string }; geometry?: { x?: number; y?: number } };
  // it also lists cameras of its neighbours, which come from the neighbours themselves
  return points(rows<Row>(j, 'features').map(({ attributes: c, geometry: g }) => (str(c?.ImageURL).startsWith('https://images.wsdot.wa.gov/') ? point({ id: `wa-${str(c?.OBJECTID)}`, lon: g?.x, lat: g?.y, title: str(c?.CameraTitle), kind: 'road', image: str(c?.ImageURL), facts: [['operator', 'WSDOT'], ['city', 'Washington, US']] }) : null)));
}

export function parseOregon(j: unknown): OsintPoint[] {
  type Row = { attributes?: { cameraId?: number; filename?: string; latitude?: number; longitude?: number; title?: string } };
  return points(rows<Row>(j, 'features').map(({ attributes: c }) => (c?.filename ? point({ id: `or-${str(c.cameraId)}`, lon: c.longitude, lat: c.latitude, title: str(c.title), kind: 'road', image: `https://tripcheck.com/RoadCams/cams/${encodeURIComponent(c.filename)}`, facts: [['operator', 'Oregon DOT'], ['city', 'Oregon, US']] }) : null)));
}

export function parseColumbia(j: unknown): OsintPoint[] {
  type Row = { id?: number; name?: string; caption?: string; is_on?: boolean; should_appear?: boolean; region_name?: string; location?: { coordinates?: number[] } };
  return points(rows<Row>(j).map((c) => (c.is_on && c.should_appear ? point({ id: `bc-${str(c.id)}`, lon: c.location?.coordinates?.[0], lat: c.location?.coordinates?.[1], title: str(c.name), kind: 'road', image: `https://www.drivebc.ca/images/${str(c.id)}.jpg`, facts: [['direction', str(c.caption)], ['operator', 'DriveBC'], ['city', [str(c.region_name), 'British Columbia, CA'].filter(Boolean).join(', ')]] }) : null)));
}

export function parseSeattle(j: unknown): OsintPoint[] {
  type Row = { PointCoordinate?: number[]; Cameras?: { Id?: string; Description?: string; ImageUrl?: string; Type?: string }[] };
  // the state's cameras in the town are in the state's own list
  return points(rows<Row>(j, 'Features').flatMap(({ PointCoordinate: at, Cameras }) => (Cameras ?? []).map((c) => (c.Type === 'sdot' ? point({ id: `sea-${str(c.Id)}`, lon: at?.[1], lat: at?.[0], title: str(c.Description), kind: 'road', image: `https://www.seattle.gov/trafficcams/images/${encodeURIComponent(str(c.ImageUrl))}`, facts: [['operator', 'Seattle DOT'], ['city', 'Seattle, US']] }) : null))));
}

export function parseAustin(j: unknown): OsintPoint[] {
  type Row = { camera_id?: string; location_name?: string; camera_status?: string; screenshot_address?: string; location?: { coordinates?: number[] } };
  return points(rows<Row>(j).map((c) => (c.camera_status === 'TURNED_ON' ? point({ id: `atx-${str(c.camera_id)}`, lon: c.location?.coordinates?.[0], lat: c.location?.coordinates?.[1], title: str(c.location_name).replace(/\s+/g, ' '), kind: 'road', image: str(c.screenshot_address), facts: [['operator', 'City of Austin'], ['city', 'Austin, US']] }) : null)));
}

export function parseCalgary(j: unknown): OsintPoint[] {
  type Row = { camera_url?: { url?: string }; camera_location?: string; point?: { coordinates?: number[] } };
  return points(rows<Row>(j).map((c) => point({ id: `yyc-${last(str(c.camera_url?.url))}`, lon: c.point?.coordinates?.[0], lat: c.point?.coordinates?.[1], title: str(c.camera_location).trim(), kind: 'road', image: str(c.camera_url?.url), facts: [['operator', 'City of Calgary'], ['city', 'Calgary, CA']] })));
}

export function parseToronto(j: unknown): OsintPoint[] {
  type Row = { properties?: { REC_ID?: number; IMAGEURL?: string; MAINROAD?: string; CROSSROAD?: string }; geometry?: { coordinates?: number[][] } };
  return points(rows<Row>(j, 'features').map(({ properties: c, geometry: g }) => point({ id: `tor-${str(c?.REC_ID)}`, lon: g?.coordinates?.[0]?.[0], lat: g?.coordinates?.[0]?.[1], title: [str(c?.MAINROAD), str(c?.CROSSROAD)].filter(Boolean).join(' / '), kind: 'road', image: str(c?.IMAGEURL), facts: [['operator', 'City of Toronto'], ['city', 'Toronto, CA']] })));
}

/** Degrees from the metres of the Lithuanian grid (LKS-94, EPSG:3346): the transverse Mercator backwards, good to a metre. */
export function fromLithuanianGrid(x: number, y: number): [lon: number, lat: number] {
  const [a, f, k0] = [6_378_137, 1 / 298.257222101, 0.9998];
  const e2 = f * (2 - f);
  const ep2 = e2 / (1 - e2);
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const mu = y / k0 / (a * (1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256));
  const p = mu + ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) + ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) + ((151 * e1 ** 3) / 96) * Math.sin(6 * mu);
  const [sin, cos, tan] = [Math.sin(p), Math.cos(p), Math.tan(p)];
  const c = ep2 * cos ** 2;
  const t = tan ** 2;
  const n = a / Math.sqrt(1 - e2 * sin ** 2);
  const r = (a * (1 - e2)) / (1 - e2 * sin ** 2) ** 1.5;
  const d = (x - 500_000) / (n * k0);
  const lat = p - ((n * tan) / r) * (d ** 2 / 2 - ((5 + 3 * t + 10 * c - 4 * c ** 2 - 9 * ep2) * d ** 4) / 24);
  const lon = (d - ((1 + 2 * t + c) * d ** 3) / 6 + ((5 - 2 * c + 28 * t - 3 * c ** 2 + 8 * ep2 + 24 * t ** 2) * d ** 5) / 120) / cos;
  return [24 + (lon * 180) / Math.PI, (lat * 180) / Math.PI];
}

export function parseLithuania(j: unknown): OsintPoint[] {
  type Row = { id?: number; name?: string; roadName?: string; image?: string; x?: number; y?: number };
  return points(
    rows<Row>(j).map((c) => {
      if (typeof c.x !== 'number' || typeof c.y !== 'number') return null;
      const [lon, lat] = fromLithuanianGrid(c.x, c.y);
      return point({ id: `lt-${str(c.id)}`, lon, lat, title: str(c.name), kind: 'road', image: str(c.image), facts: [['direction', str(c.roadName)], ['operator', 'Via Lietuva'], ['country', 'LT']] });
    }),
  );
}

/** Webcams of valleys and slopes, only those given away for any use (CC0) and with a picture of their own. */
export function parseTyrol(j: unknown): OsintPoint[] {
  type Row = { Id?: string; Webcamurl?: string; Webcamname?: Record<string, string>; LicenseInfo?: { License?: string; ClosedData?: boolean; LicenseHolder?: string }; GpsInfo?: { Latitude?: number; Longitude?: number }[] };
  return points(
    rows<Row>(j, 'Items').map((c) => {
      const image = openPicture(str(c.Webcamurl));
      if (!image || c.LicenseInfo?.License !== 'CC0' || c.LicenseInfo.ClosedData) return null;
      return point({ id: `bz-${str(c.Id)}`, lon: c.GpsInfo?.[0]?.Longitude, lat: c.GpsInfo?.[0]?.Latitude, title: str(c.Webcamname?.['en'] ?? c.Webcamname?.['it'] ?? c.Webcamname?.['de']), kind: 'road', image, facts: [['operator', new URL(image).hostname], ['city', 'South Tyrol, IT']] });
    }),
  );
}

const WASHINGTON = 'https://data.wsdot.wa.gov/arcgis/rest/services/TravelInformation/TravelInfoCamerasWeather/FeatureServer/0/query?where=1%3D1&outFields=OBJECTID,CameraTitle,ImageURL&returnGeometry=true&outSR=4326&resultRecordCount=2000&f=json';
const TORONTO = 'https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/a3309088-5fd4-4d34-8297-77c8301840ac/resource/4a568300-c7f8-496d-b150-dff6f5dc6d4f/download/traffic-camera-list-4326.geojson';
const TYROL = 'https://tourism.api.opendatahub.com/v1/WebcamInfo?pagenumber=1&pagesize=1000&active=true&source=dss,a22&fields=Id,LicenseInfo,GpsInfo,Webcamurl,Webcamname';

export const moreCameras = (deps: FeedDeps): Promise<OsintPoint[]>[] => [
  getJson(deps, WASHINGTON, 30_000).then(parseWashington),
  // a script file by its name, plain JSON by what is in it
  getText(deps, 'https://tripcheck.com/Scripts/map/data/cctvinventory.js', 30_000).then((t) => parseOregon(JSON.parse(t))),
  getJson(deps, 'https://www.drivebc.ca/api/webcams/', 40_000).then(parseColumbia),
  getJson(deps, 'https://web.seattle.gov/Travelers/api/Map/Data?zoomId=18&type=2', 30_000).then(parseSeattle),
  getJson(deps, 'https://data.austintexas.gov/resource/b4k4-adkb.json?$limit=5000', 30_000).then(parseAustin),
  getJson(deps, 'https://data.calgary.ca/resource/k7p9-kppz.json?$limit=2000', 30_000).then(parseCalgary),
  getJson(deps, TORONTO, 30_000).then(parseToronto),
  getJson(deps, 'https://eismoinfo.lt/eismoinfo-backend/camera-info-table', 30_000).then(parseLithuania),
  getJson(deps, TYROL, 30_000).then(parseTyrol),
];

/** where each of them keeps its pictures, and nothing beside them */
export const MORE_PICTURES: Record<string, RegExp> = {
  'images.wsdot.wa.gov': /^\/[\w./% -]+\.jpe?g$/i,
  'tripcheck.com': /^\/RoadCams\/cams\/[^/]+\.jpe?g$/i,
  'www.drivebc.ca': /^\/images\/\d+\.jpg$/,
  'www.seattle.gov': /^\/trafficcams\/images\/[^/]+\.jpe?g$/i,
  'cctv.austinmobility.io': /^\/image\/\d+\.jpg$/,
  'trafficcam.calgary.ca': /^\/loc\d+\.jpg$/,
  'opendata.toronto.ca': /^\/transportation\/tmc\/rescucameraimages\/CameraImages\/loc\w+\.jpg$/,
  'eismoinfo.lt': /^\/eismoinfo-backend\/image-provider\/camera\/last$/,
};
