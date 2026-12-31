/**
 * The layers of «Разведка»: what each one shows, whose data it is and how it is asked. Both sides read this list: the
 * main process to know when to ask again, the screen to draw the switches and the colours. Words live in `ru.osint`.
 *
 * `world` = one answer for the whole planet, every point of it drawn. `field` = a list of the whole planet too long for
 * that (hundreds of thousands): it stays in the main process, and the map asks what of it the view shows, from any height.
 */

export const LAYER_GROUPS = ['move', 'watch', 'net', 'infra', 'earth', 'news', 'own'] as const;
export type LayerGroup = (typeof LAYER_GROUPS)[number];

export const LAYER_IDS = [
  'air',
  'mil',
  'ships',
  'airports',
  'sats',
  'station',
  'roadcams',
  'cams',
  'plates',
  'radars',
  'webcams',
  'outages',
  'cables',
  'datacenters',
  'masts',
  'power',
  'bases',
  'quakes',
  'disasters',
  'fires',
  'smog',
  'unrest',
  'firms',
  'cases',
] as const;
export type LayerId = (typeof LAYER_IDS)[number];

export interface LayerDef {
  id: LayerId;
  group: LayerGroup;
  scope: 'world' | 'field';
  /** how long an answer stays fresh, seconds */
  ttl: number;
  color: string;
  /** many points close together are shown as one with a number */
  cluster: boolean;
  /** the data's owner, shown on the card and under the map */
  source: string;
  link: string;
  /** on when the section is opened for the first time */
  on: boolean;
}

const def = (id: LayerId, group: LayerGroup, color: string, ttl: number, source: string, link: string, more: Partial<LayerDef> = {}): LayerDef => ({
  id,
  group,
  scope: 'world',
  ttl,
  color,
  cluster: false,
  source,
  link,
  on: false,
  ...more,
});

const DAYS = 86_400;
const field = { scope: 'field' } as const;
const OSM = 'OpenStreetMap';
const OSM_LINK = 'https://www.openstreetmap.org/copyright';

export const LAYERS: readonly LayerDef[] = [
  def('air', 'move', '#cfd8e3', 12, 'adsb.lol · OpenSky', 'https://adsb.lol', { on: true }),
  def('mil', 'move', '#c9a77c', 30, 'adsb.lol', 'https://adsb.lol', { on: true }),
  def('ships', 'move', '#6fb3ad', 30, 'Digitraffic · aisstream.io', 'https://www.digitraffic.fi/en/marine-traffic/'),
  def('airports', 'move', '#9db4d6', 30 * DAYS, 'OurAirports', 'https://ourairports.com/data/', field),
  def('sats', 'move', '#aeb9c6', 5, 'CelesTrak', 'https://celestrak.org', field),
  def('station', 'move', '#f4f7fa', 10, 'CelesTrak', 'https://celestrak.org', { on: true }),
  def('roadcams', 'watch', '#7fb7d9', 6 * 3600, 'TfL · Iowa DOT · DelDOT · WSDOT · ODOT · DriveBC · Seattle · Austin · Calgary · Toronto · Caltrans · Digitraffic · eismoinfo.lt · Open Data Hub · DGT · NZTA · TfNSW · Vegagerðin · data.gov.hk', 'https://tfl.gov.uk/info-for/open-data-users/', { cluster: true, on: true }),
  def('cams', 'watch', '#d0646b', 7 * DAYS, OSM, OSM_LINK, { ...field, on: true }),
  def('plates', 'watch', '#d8a24a', 7 * DAYS, OSM, OSM_LINK, field),
  def('radars', 'watch', '#a5d66f', 7 * DAYS, `${OSM} · GITD`, OSM_LINK, field),
  def('webcams', 'watch', '#86c9b4', 7 * DAYS, OSM, OSM_LINK, field),
  def('outages', 'net', '#b79be6', 900, 'IODA, Georgia Tech', 'https://ioda.inetintel.cc.gatech.edu', { on: true }),
  def('cables', 'net', '#5f8fc2', 7 * DAYS, 'TeleGeography', 'https://www.submarinecablemap.com', { on: true }),
  def('datacenters', 'net', '#8fa3b8', 7 * DAYS, 'PeeringDB · OpenStreetMap', 'https://www.peeringdb.com', field),
  def('masts', 'infra', '#5f9e88', 7 * DAYS, OSM, OSM_LINK, field),
  def('power', 'infra', '#e0c36a', 7 * DAYS, OSM, OSM_LINK, field),
  def('bases', 'infra', '#a08c6a', 7 * DAYS, OSM, OSM_LINK, field),
  def('quakes', 'earth', '#d9774f', 300, 'USGS', 'https://earthquake.usgs.gov', { on: true }),
  def('disasters', 'earth', '#e05d5d', 1800, 'GDACS · NASA EONET', 'https://www.gdacs.org', { on: true }),
  def('fires', 'earth', '#ef8b4a', 3 * 3600, 'NASA FIRMS', 'https://firms.modaps.eosdis.nasa.gov', { ...field, on: true }),
  def('smog', 'earth', '#9aa86a', 600, 'Sensor.Community', 'https://sensor.community', field),
  def('unrest', 'news', '#e07fa0', 900, 'GDELT', 'https://www.gdeltproject.org', { cluster: true }),
  def('firms', 'own', '#d9d4f2', 60, 'S3X REVERSE', ''),
  def('cases', 'own', '#ffffff', 5, 'S3X REVERSE', '', { on: true }),
];

const BY_ID = new Map(LAYERS.map((l) => [l.id, l]));
export const layerDef = (id: LayerId): LayerDef => BY_ID.get(id)!;

/** the deepest zoom each picture of the ground is drawn at; the map stretches the last one beyond it */
export const TILE_DEPTH = { street: 14, day: 13, night: 8, relief: 12, radar: 7 } as const;

/** west, south, east, north */
export type Box = readonly [number, number, number, number];

/** The box grown to whole cells, so neighbouring views of one place give the same request. */
export function snapBox(box: Box, cell: number): Box {
  const down = (v: number) => Math.round(Math.floor(v / cell + 1e-9) * cell * 1e4) / 1e4;
  const up = (v: number) => Math.round(Math.ceil(v / cell - 1e-9) * cell * 1e4) / 1e4;
  return [Math.max(-180, down(box[0])), Math.max(-85, down(box[1])), Math.min(180, up(box[2])), Math.min(85, up(box[3]))];
}

/** Cells along one side at most: a wider view is asked only around its middle (a tilted map sees very far). */
export const CELLS_MAX = 12;

/** The part of the view that is asked: the middle of it when the view is wider than `CELLS_MAX` cells. */
export function askBox(box: Box, cell: number): { box: Box; whole: boolean } {
  const most = CELLS_MAX * cell;
  const mid = (a: number, b: number): [number, number] => (b - a <= most ? [a, b] : [(a + b) / 2 - most / 2 + cell / 2, (a + b) / 2 + most / 2 - cell / 2]);
  const [w, e] = mid(box[0], box[2]);
  const [s, n] = mid(box[1], box[3]);
  return { box: snapBox([w, s, e, n], cell), whole: w === box[0] && s === box[1] };
}
