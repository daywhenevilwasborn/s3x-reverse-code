import type { Place } from './contract';
import { getJson, num, str, type FeedDeps } from './feeds/common';

/** The free geocoder of OpenStreetMap asks for one request a second at most. */
const PAUSE_MS = 1100;
const KEEP = 200;

export class Places {
  private line: Promise<unknown> = Promise.resolve();
  private readonly kept = new Map<string, Place[]>();

  constructor(private readonly deps: FeedDeps) {}

  /** `country` = two letters: the answer may only lie there. */
  find(q: string, limit = 6, country = ''): Promise<Place[]> {
    const key = `${limit} ${country} ${q.toLowerCase()}`;
    const hit = this.kept.get(key);
    if (hit) return Promise.resolve(hit);
    const turn = this.line.then(async () => {
      const found = parsePlaces(await getJson(this.deps, `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=${limit}${country ? `&countrycodes=${country.toLowerCase()}` : ''}&q=${encodeURIComponent(q)}`, 12_000));
      this.kept.set(key, found);
      while (this.kept.size > KEEP) this.kept.delete(this.kept.keys().next().value!);
      return found;
    });
    this.line = turn.catch(() => undefined).then(() => this.deps.clock.wait(PAUSE_MS));
    return turn;
  }

  /**
   * Where a firm's address is: the whole of it, and when the map does not know the house, its town. Only inside the
   * firm's own country, and for a Polish one only under its postcode: Poland has dozens of villages called Gola, and
   * the wrong one is a worse answer than none.
   */
  async locate(address: string, country: string): Promise<Place | null> {
    const code = POSTCODE_PL.exec(address)?.[0] ?? '';
    const town = address.split(',').at(-1)?.trim() ?? '';
    for (const q of new Set([address, town, code])) {
      const place = q ? (await this.find(q, 1, country))[0] : undefined;
      if (place?.title.includes(code)) return place;
    }
    return null;
  }
}

const POSTCODE_PL = /\b\d{2}-\d{3}\b/;

export function parsePlaces(j: unknown): Place[] {
  type Row = { display_name?: string; lon?: string; lat?: string; boundingbox?: string[] };
  const seen = new Set<string>();
  return (Array.isArray(j) ? (j as Row[]) : []).flatMap((r) => {
    // one square comes back once for every piece of its pavement
    const same = str(r.display_name).split(',').slice(0, 4).join();
    if (seen.has(same)) return [];
    seen.add(same);
    const lon = num(r.lon);
    const lat = num(r.lat);
    if (lon === null || lat === null) return [];
    const [s, n, w, e] = (r.boundingbox ?? []).map(num);
    const box = [w, s, e, n];
    return [{ title: str(r.display_name), lon, lat, box: box.every((v) => typeof v === 'number') ? (box as [number, number, number, number]) : null }];
  });
}
