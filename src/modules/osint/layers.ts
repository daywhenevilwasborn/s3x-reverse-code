/**
 * The layers of «Разведка»: what each one shows, whose data it is and how it is asked. Both sides read this list: the
 * main process to know when to ask again, the screen to draw the switches and the colours. Words live in `ru.osint`.
 *
 * `world` = one answer for the whole planet, kept until it is old. `view` = asked for the part of the map on the screen,
 * from a zoom where that part is small enough for the source.
 */

export const LAYER_GROUPS = ['move', 'watch', 'net', 'infra', 'earth', 'news', 'own'] as const;
export type LayerGroup = (typeof LAYER_GROUPS)[number];

export const LAYER_IDS = [
  'air',
  'mil',
  'ships',
  'station',
  'roadcams',
  'cams',
  'plates',
  'outages',
  'cables',
  'datacenters',
  'masts',
  'power',
  'bases',
  'quakes',
  'disasters',
  'smog',
  'unrest',
  'firms',
  'cases',
] as const;
export type LayerId = (typeof LAYER_IDS)[number];

export interface LayerDef {
  id: LayerId;
  group: LayerGroup;
  scope: 'world' | 'view';
  /** the zoom from which a `view` layer is asked */
  minZoom: number;
  /** a `view` layer asks for whole cells of this many degrees, so a small move of the map asks nothing new */
  cell: number;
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
  minZoom: 0,
  cell: 0,
  ttl,
  color,
  cluster: false,
  source,
  link,
  on: false,
  ...more,
});

const OSM = 'OpenStreetMap';
const OSM_LINK = 'https://www.openstreetmap.org/copyright';

export const LAYERS: readonly LayerDef[] = [
  def('air', 'move', '#cfd8e3', 12, 'adsb.lol · OpenSky', 'https://adsb.lol'),
  def('mil', 'move', '#c9a77c', 30, 'adsb.lol', 'https://adsb.lol', { on: true }),
  def('ships', 'move', '#6fb3ad', 30, 'Digitraffic · aisstream.io', 'https://www.digitraffic.fi/en/marine-traffic/'),
  def('station', 'move', '#f4f7fa', 10, 'wheretheiss.at', 'https://wheretheiss.at', { on: true }),
  def('roadcams', 'watch', '#7fb7d9', 6 * 3600, 'TfL · Caltrans · Digitraffic', 'https://tfl.gov.uk/info-for/open-data-users/', { cluster: true, on: true }),
  def('cams', 'watch', '#c2585f', 24 * 3600, OSM, OSM_LINK, { scope: 'view', minZoom: 11, cell: 0.1, cluster: true }),
  def('plates', 'watch', '#d8a24a', 24 * 3600, OSM, OSM_LINK, { scope: 'view', minZoom: 8, cell: 1, cluster: true }),
  def('outages', 'net', '#b79be6', 900, 'IODA, Georgia Tech', 'https://ioda.inetintel.cc.gatech.edu', { on: true }),
  def('cables', 'net', '#5f8fc2', 7 * 86_400, 'TeleGeography', 'https://www.submarinecablemap.com'),
  def('datacenters', 'net', '#8fa3b8', 7 * 86_400, 'PeeringDB', 'https://www.peeringdb.com', { cluster: true }),
  def('masts', 'infra', '#5f9e88', 24 * 3600, OSM, OSM_LINK, { scope: 'view', minZoom: 9, cell: 0.25, cluster: true }),
  def('power', 'infra', '#e0c36a', 24 * 3600, OSM, OSM_LINK, { scope: 'view', minZoom: 7, cell: 1, cluster: true }),
  def('bases', 'infra', '#a08c6a', 24 * 3600, OSM, OSM_LINK, { scope: 'view', minZoom: 7, cell: 1, cluster: true }),
  def('quakes', 'earth', '#d9774f', 300, 'USGS', 'https://earthquake.usgs.gov', { on: true }),
  def('disasters', 'earth', '#e05d5d', 1800, 'GDACS · NASA EONET', 'https://www.gdacs.org', { on: true }),
  def('smog', 'earth', '#9aa86a', 600, 'Sensor.Community', 'https://sensor.community', { scope: 'view', minZoom: 7, cell: 1 }),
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
