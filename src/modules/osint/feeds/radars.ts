import { getBytes, getJson, num, str, type FeedDeps } from './common';
import type { OsmLists } from './osm';

/**
 * Speed cameras: what people marked on OpenStreetMap all over the world, and for Poland the road inspectorate's own list
 * (GITD, CC0), which also knows the stretches with an average speed and the cameras at red lights. It comes out twice a
 * year as a new file, so its address is looked up every time.
 */
const DATASET = 'https://api.dane.gov.pl/1.4/datasets/4364/resources?per_page=30&sort=-data_date';
const POLAND = [48.9, 14, 55, 24.3] as const;
const FILE_BYTES = 3_000_000;
/** a mark of the open map this near to one of the official list is the same camera, degrees of latitude (~250 m) */
const SAME = 0.00225;

const KINDS: [RegExp, string][] = [
  [/kolejow/, 'crossing'],
  [/czerwone/, 'redlight'],
  [/odcinkow/, 'section'],
  [/punktow/, 'radar'],
];

export interface PolishRadar {
  code: string;
  lat: number;
  lon: number;
  kind: string;
  place: string;
  street: string;
  road: string;
  /** where a measured stretch ends, and how long it is, m */
  to: [lat: number, lon: number] | null;
  length: number | null;
}

/** The agency writes in one of two encodings, and «51,12» for 51.12. */
export function parsePolish(file: Uint8Array): PolishRadar[] {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(file);
  } catch {
    text = new TextDecoder('windows-1250').decode(file);
  }
  const [head = '', ...rows] = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const names = head.toLowerCase().split(';').map((n) => n.trim());
  const col = (start: string) => names.findIndex((n) => n.startsWith(start));
  const at = { type: col('rodzaj'), place: col('miejscowo'), street: col('ulica'), road: col('nr drogi'), rank: col('kategoria'), code: col('kod'), length: col('długość odcinka'), lat: col('szerokość geograficzna - pocz'), lon: col('długość geograficzna - pocz'), toLat: col('szerokość geograficzna - kon'), toLon: col('długość geograficzna - kon') };
  if (Object.values(at).includes(-1)) throw new Error('dane.gov.pl: the list has other columns');
  const out = new Map<string, PolishRadar>();
  for (const row of rows) {
    const f = row.split(';').map((v) => v.replace(/[|"]/g, ' ').replace(/\s+/g, ' ').trim());
    const number = (i: number) => num((f[i] ?? '').replace(',', '.'));
    const [lat, lon, toLat, toLon] = [number(at.lat), number(at.lon), number(at.toLat), number(at.toLon)];
    const kind = KINDS.find(([re]) => re.test(f[at.type] ?? ''))?.[1];
    if (!lat || !lon || !kind) continue;
    const code = f[at.code] || `${lat},${lon}`;
    // two instruments of one place are one camera on the map
    if (out.has(code)) continue;
    const [road, rank] = [f[at.road] ?? '', f[at.rank] ?? ''];
    out.set(code, { code, lat, lon, kind, place: f[at.place] ?? '', street: f[at.street] ?? '', road: /^\d+$/.test(road) && /^D[KW]$/.test(rank) ? rank + road : /^[AS]\d+$/.test(road) ? road : '', to: toLat && toLon ? [toLat, toLon] : null, length: number(at.length) });
  }
  return [...out.values()];
}

/** The two lists as one: the official mark stands, and takes the speed limit from the one people made beside it. */
export function joinRadars(osm: string, polish: readonly PolishRadar[]): string {
  const cell = (lat: number, lon: number) => `${Math.floor(lat / 0.01)} ${Math.floor(lon / 0.01)}`;
  const near = new Map<string, number[]>();
  polish.forEach((p, i) => {
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        const key = cell(p.lat + a * 0.01, p.lon + b * 0.01);
        near.set(key, [...(near.get(key) ?? []), i]);
      }
    }
  });
  const limits = polish.map(() => '');
  const kept: string[] = [];
  for (const line of osm.split('\n')) {
    if (!line) continue;
    const [, , a, b, limit] = line.split('|');
    const [lat, lon] = [Number(a), Number(b)];
    const inside = lat > POLAND[0] && lon > POLAND[1] && lat < POLAND[2] && lon < POLAND[3];
    const same = inside ? (near.get(cell(lat, lon)) ?? []).find((i) => Math.abs(polish[i]!.lat - lat) < SAME && Math.abs(polish[i]!.lon - lon) < SAME * 1.6) : undefined;
    if (same === undefined) kept.push(line);
    else if (polish[same]!.kind === 'radar') limits[same] ||= limit ?? '';
  }
  const own = polish.map((p, i) => ['pl', p.code, p.lat, p.lon, limits[i], '', p.kind, p.place, p.street, p.road, p.to?.[0] ?? '', p.to?.[1] ?? '', p.length ?? ''].join('|'));
  return `${[...kept, ...own].join('\n')}\n`;
}

export async function radarList(deps: FeedDeps, lists: OsmLists): Promise<Uint8Array> {
  const [osm, polish] = await Promise.all([
    lists.read('radars'),
    // without the official list the map still has what people marked
    polishRadars(deps).catch(() => []),
  ]);
  return new TextEncoder().encode(joinRadars(new TextDecoder().decode(osm), polish));
}

async function polishRadars(deps: FeedDeps): Promise<PolishRadar[]> {
  const j = (await getJson(deps, DATASET, 15_000)) as { data?: { attributes?: { title?: string; file_url?: string | null } }[] };
  const file = str(j.data?.find((r) => /lokalizacji/i.test(r.attributes?.title ?? ''))?.attributes?.file_url);
  if (!file.startsWith('https://api.dane.gov.pl/media/')) throw new Error('dane.gov.pl: no list of places');
  return parsePolish(await getBytes(deps, file, FILE_BYTES, 20_000));
}
