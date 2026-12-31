import { inflateRawSync } from 'node:zlib';
import type { OsintPoint } from '../contract';
import { getBytes, getText, num, point, points, together, type FeedDeps, type Found } from './common';

/**
 * Protests and violence in the world's news: GDELT reads the news every quarter of an hour and a machine writes down who
 * did what and where. The machine makes mistakes (a football «attack», a film's «murder»), so the card always leads to
 * the article, and only events placed in a town and told by several mentions are taken.
 */
const LAST = 'https://data.gdeltproject.org/gdeltv2/lastupdate.txt';
/** quarter-hours shown together */
const FILES = 6;
const FILE_BYTES = 6_000_000;
const TABLE_BYTES = 40_000_000;
/** the columns of the export table (GDELT 2.0 event codebook) */
const COL = { id: 0, root: 25, base: 27, code: 28, mentions: 31, placeKind: 51, place: 52, lat: 56, lon: 57, added: 59, url: 60 } as const;
const KINDS: Record<string, string> = { '14': 'protest', '18': 'attack', '19': 'fight', '20': 'massacre' };
/** of the assaults only bombings and assassinations: the rest of that code is everyday crime from the local papers */
const ATTACKS = ['183', '185', '186'];
const MENTIONS_MIN = 3;

/** The first file of a zip archive (GDELT's hold one): found by the directory at the end, unpacked up to a limit. */
export function unzipFirst(zip: Uint8Array, max = TABLE_BYTES): Buffer {
  const b = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 20 > b.length) throw new Error('not a zip archive');
  const dir = b.readUInt32LE(end + 16);
  if (dir + 46 > b.length || b.readUInt32LE(dir) !== 0x02014b50) throw new Error('broken zip archive');
  const method = b.readUInt16LE(dir + 10);
  const size = b.readUInt32LE(dir + 20);
  const local = b.readUInt32LE(dir + 42);
  if (local + 30 > b.length) throw new Error('broken zip archive');
  const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
  const packed = b.subarray(start, start + size);
  if (method === 0) return packed.subarray(0, max);
  if (method !== 8) throw new Error(`zip method ${method}`);
  return inflateRawSync(packed, { maxOutputLength: max });
}

/** The address of an article often carries its headline: «…/police-clash-with-farmers-in-lyon-1234.html». */
export function headline(url: string): string {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return '';
  }
  const words = (path.split('/').filter(Boolean).sort((a, b) => b.split('-').length - a.split('-').length)[0] ?? '')
    .replace(/\.\w{2,5}$/, '')
    .split(/[-_.]+/)
    .filter((w) => w && !/^\d{3,}$/.test(w) && !/^[0-9a-f]{8,}$/i.test(w));
  if (words.length < 4) return '';
  const text = words.join(' ');
  return (text[0]!.toUpperCase() + text.slice(1)).slice(0, 160);
}

const timeOf = (s: string): string | null => (/^\d{14}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:00.000Z` : null);

export function parseEvents(table: string): OsintPoint[] {
  const best = new Map<string, OsintPoint & { mentions: number }>();
  for (const line of table.split('\n')) {
    const c = line.split('\t');
    const kind = KINDS[c[COL.code] ?? ''];
    const mentions = num(c[COL.mentions]) ?? 0;
    // 3 and 4 = a town; a country's or a state's middle is not where it happened
    if (kind === 'attack' && !ATTACKS.includes(c[COL.base] ?? '')) continue;
    if (!kind || c[COL.root] !== '1' || mentions < MENTIONS_MIN || !/^[34]$/.test(c[COL.placeKind] ?? '')) continue;
    const url = (c[COL.url] ?? '').trim();
    const place = c[COL.place] ?? '';
    const p = point({
      id: `gd-${c[COL.id]}`,
      lon: c[COL.lon],
      lat: c[COL.lat],
      title: headline(url) || place,
      kind,
      weight: 0.25 + mentions / 40,
      at: timeOf(c[COL.added] ?? ''),
      url,
      facts: [['city', place], ['mentions', mentions], ['site', hostOf(url)]],
    });
    if (!p || !p.url) continue;
    const key = p.url;
    if ((best.get(key)?.mentions ?? 0) < mentions) best.set(key, { ...p, mentions });
  }
  return [...best.values()].map(({ mentions: _m, ...p }) => p);
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/** The addresses of the last quarter-hours, newest first, from the file that names the newest one. */
export function eventFiles(last: string, count = FILES): string[] {
  const m = /gdeltv2\/(\d{14})\.export\.CSV\.zip/.exec(last);
  const newest = m ? timeOf(m[1]!) : null;
  if (!newest) throw new Error('data.gdeltproject.org: no file named');
  return Array.from({ length: count }, (_, i) => {
    const stamp = new Date(Date.parse(newest) - i * 15 * 60_000).toISOString().replace(/\D/g, '').slice(0, 14);
    return `https://data.gdeltproject.org/gdeltv2/${stamp}.export.CSV.zip`;
  });
}

export async function unrest(deps: FeedDeps): Promise<Found> {
  const files = eventFiles(await getText(deps, LAST));
  const { items, partial } = await together(files.map((url) => getBytes(deps, url, FILE_BYTES).then((zip) => parseEvents(unzipFirst(zip).toString('utf8')))));
  // one story comes back in several files: the newest telling stays
  return { points: points([...new Map([...items].reverse().map((p) => [p.url, p])).values()]), partial };
}
