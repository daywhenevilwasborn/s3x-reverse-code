import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import { loadSolSeries, openSessions, SESSIONS, solTrendAt, SOL_HOURS } from './regime';
import { keepSky } from './worldLive';

/**
 * «Мир», after a fund's data screen: ships, jets, night lights, bets, what people read. They move markets too, so
 * they feed the trading here.
 *
 * What is collected here, all of it free and without keys: ships through the sea chokepoints (IMF PortWatch), aircraft
 * in the air (OpenSky), prediction markets (Polymarket), what people read (Wikipedia). The honest part, said on the
 * screen too: ships and jets move oil, grain and stocks over weeks — not a memecoin over the next hour. For memecoins
 * the world matters through three doors, and those are what this module turns its data into: who is awake (the
 * sessions — the lab tests them on the history), which way SOL goes (the tide under every Solana coin — tested too),
 * and what people talk about right now (a coin named after the topic of the day — matched live, below).
 */

const UA = 'S3X-REVERSE/0.1 (desktop app)';

export const CHOKEPOINTS: Record<string, { name: string; lat: number; lon: number }> = {
  chokepoint1: { name: 'Суэцкий канал', lat: 30.6, lon: 32.35 },
  chokepoint2: { name: 'Панамский канал', lat: 9.1, lon: -79.7 },
  chokepoint3: { name: 'Босфор', lat: 41.1, lon: 29.05 },
  chokepoint4: { name: 'Баб-эль-Мандеб', lat: 12.6, lon: 43.4 },
  chokepoint5: { name: 'Малаккский пролив', lat: 2.5, lon: 101.2 },
  chokepoint6: { name: 'Ормузский пролив', lat: 26.6, lon: 56.4 },
  chokepoint7: { name: 'Мыс Доброй Надежды', lat: -34.4, lon: 18.5 },
  chokepoint8: { name: 'Гибралтар', lat: 36.0, lon: -5.6 },
  chokepoint9: { name: 'Ла-Манш (Дувр)', lat: 51.0, lon: 1.45 },
  chokepoint10: { name: 'Эресунн', lat: 55.9, lon: 12.7 },
  chokepoint11: { name: 'Тайваньский пролив', lat: 24.5, lon: 119.5 },
  chokepoint12: { name: 'Корейский пролив', lat: 34.5, lon: 129.0 },
  chokepoint13: { name: 'Сангарский пролив', lat: 41.5, lon: 140.5 },
  chokepoint14: { name: 'Лусонский пролив', lat: 20.5, lon: 121.0 },
  chokepoint15: { name: 'Ломбок', lat: -8.7, lon: 115.7 },
  chokepoint16: { name: 'Омбай', lat: -8.4, lon: 125.0 },
  chokepoint17: { name: 'Бохайский пролив', lat: 38.3, lon: 121.0 },
  chokepoint18: { name: 'Торресов пролив', lat: -10.4, lon: 142.2 },
  chokepoint19: { name: 'Зондский пролив', lat: -6.0, lon: 105.8 },
  chokepoint20: { name: 'Макасарский пролив', lat: -2.0, lon: 117.5 },
  chokepoint21: { name: 'Магелланов пролив', lat: -53.5, lon: -70.5 },
  chokepoint22: { name: 'Юкатанский пролив', lat: 21.8, lon: -85.8 },
  chokepoint23: { name: 'Наветренный пролив', lat: 20.0, lon: -73.8 },
  chokepoint24: { name: 'Пролив Мона', lat: 18.2, lon: -67.9 },
  chokepoint25: { name: 'Балабак', lat: 7.6, lon: 117.0 },
  chokepoint26: { name: 'Берингов пролив', lat: 65.8, lon: -169.0 },
  chokepoint27: { name: 'Миндоро', lat: 12.5, lon: 120.6 },
  chokepoint28: { name: 'Керченский пролив', lat: 45.3, lon: 36.5 },
};

export const SKY_REGIONS = [
  { id: 'na', name: 'Северная Америка', lat: 42, lon: -100, box: [15, 72, -170, -50] },
  { id: 'eu', name: 'Европа', lat: 50, lon: 12, box: [35, 72, -25, 45] },
  { id: 'me', name: 'Ближний Восток', lat: 27, lon: 48, box: [12, 42, 34, 63] },
  { id: 'asia', name: 'Азия', lat: 32, lon: 108, box: [0, 60, 63, 150] },
] as const;

// ── reading the sources (pure: the tests feed them recorded answers) ─────────

/** PortWatch's vessel types, as the screen names them */
export const SHIP_TYPES = [
  ['tanker', 'n_tanker', 'Танкеры'],
  ['container', 'n_container', 'Контейнеровозы'],
  ['bulk', 'n_dry_bulk', 'Навалочники'],
  ['cargo', 'n_general_cargo', 'Генгрузы'],
  ['roro', 'n_roro', 'Ро-ро'],
] as const;
export type ShipType = (typeof SHIP_TYPES)[number][0];

export interface ShipRow {
  day: string;
  id: string;
  n: number;
  capacity: number | null;
  /** vessels of each type that day (absent in old rows) */
  types?: Partial<Record<ShipType, number>>;
}
export function parseShips(j: unknown): ShipRow[] {
  const feats = (j as { features?: { attributes?: Record<string, unknown> }[] })?.features ?? [];
  const out: ShipRow[] = [];
  for (const f of feats) {
    const a = f.attributes ?? {};
    const id = String(a['portid'] ?? '');
    const day = typeof a['date'] === 'number' ? new Date(a['date']).toISOString().slice(0, 10) : String(a['date'] ?? '').slice(0, 10);
    const n = Number(a['n_total']);
    if (!CHOKEPOINTS[id] || !/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(n)) continue;
    const cap = Number(a['capacity']);
    const types: Partial<Record<ShipType, number>> = {};
    for (const [k, field] of SHIP_TYPES) {
      const v = Number(a[field]);
      if (a[field] !== undefined && a[field] !== null && Number.isFinite(v)) types[k] = v;
    }
    out.push({ day, id, n, capacity: Number.isFinite(cap) ? cap : null, ...(Object.keys(types).length ? { types } : {}) });
  }
  return out;
}

export interface SkyCount {
  total: number;
  regions: Record<string, number>;
  /** a sample of positions to draw, [lon, lat] */
  dots: [number, number][];
}
export function parseSky(j: unknown, sample = 600): SkyCount {
  const states = (j as { states?: unknown[][] })?.states ?? [];
  const regions: Record<string, number> = Object.fromEntries(SKY_REGIONS.map((r) => [r.id, 0]));
  const air: [number, number][] = [];
  for (const s of states) {
    const lon = s[5];
    const lat = s[6];
    if (typeof lon !== 'number' || typeof lat !== 'number' || s[8] === true) continue;
    air.push([lon, lat]);
    for (const r of SKY_REGIONS) if (lat >= r.box[0] && lat <= r.box[1] && lon >= r.box[2] && lon <= r.box[3]) regions[r.id]! += 1;
  }
  const step = Math.max(1, Math.floor(air.length / sample));
  const dots = air.filter((_, i) => i % step === 0).slice(0, sample).map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as [number, number]);
  return { total: air.length, regions, dots };
}

export interface BetRow {
  id: string;
  question: string;
  event: string;
  prob: number;
  change: number | null;
  volume: number;
  topic: 'crypto' | 'world';
}
export function parseBets(j: unknown, topic: BetRow['topic'], max = 8): BetRow[] {
  const events = Array.isArray(j) ? (j as Record<string, unknown>[]) : [];
  const out: BetRow[] = [];
  for (const e of events) {
    const markets = Array.isArray(e['markets']) ? (e['markets'] as Record<string, unknown>[]) : [];
    // the market of the event that is still a question (not 0.1% or 99.9%), the most traded of those
    let best: { m: Record<string, unknown>; p: number; v: number } | null = null;
    for (const m of markets) {
      let prices: unknown = m['outcomePrices'];
      if (typeof prices === 'string') {
        try {
          prices = JSON.parse(prices);
        } catch {
          prices = null;
        }
      }
      const p = Array.isArray(prices) ? Number(prices[0]) : NaN;
      const v = Number(m['volume24hr'] ?? m['volume'] ?? 0) || 0;
      if (!Number.isFinite(p) || p < 0.03 || p > 0.97 || m['closed'] === true) continue;
      if (!best || v > best.v) best = { m, p, v };
    }
    if (!best) continue;
    const ch = Number(best.m['oneDayPriceChange']);
    out.push({
      id: String(best.m['id'] ?? best.m['slug'] ?? ''),
      question: String(best.m['question'] ?? '').slice(0, 160),
      event: String(e['title'] ?? '').slice(0, 160),
      prob: Math.round(best.p * 1000) / 10,
      change: Number.isFinite(ch) ? Math.round(ch * 1000) / 10 : null,
      volume: Math.round(Number(e['volume24hr'] ?? best.v) || 0),
      topic,
    });
    if (out.length >= max) break;
  }
  return out;
}

const NOT_ARTICLES = /^(Main_Page|Special:|Wikipedia:|File:|Portal:|Help:|Template:|Category:|Talk:|User:|-$|Undefined|XHamster|Cleopatra|Pornhub|xxx)/i;
export function parseAttention(j: unknown, max = 30): { title: string; views: number }[] {
  const arts = ((j as { items?: { articles?: { article: string; views: number }[] }[] })?.items?.[0]?.articles ?? []).filter((a) => !NOT_ARTICLES.test(a.article));
  return arts.slice(0, max).map((a) => ({ title: a.article.replace(/_/g, ' '), views: a.views }));
}

// ── the topic of the day in a coin's name ───────────────────────────────────

const STOP = new Set(
  'the and for with from that this what when will your have more most into about over after than then they them their there were been also just like only some such very coin token meme sol solana pump official season series film list deaths death people world united states president new year news game games movie song album show'.split(' '),
);
export const wordsOf = (s: string): string[] =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w));

export interface Topic {
  word: string;
  title: string;
  source: 'wiki' | 'news' | 'bets';
  weight: number;
}

/** The coins named after a topic of the day: a word of the name (or the ticker) is a word of a topic. */
export function matchNarratives(coins: { id: number; symbol: string; name: string; volH1: number | null }[], topics: Topic[], max = 12) {
  const byWord = new Map<string, Topic>();
  for (const t of topics) if (!byWord.has(t.word) || byWord.get(t.word)!.weight < t.weight) byWord.set(t.word, t);
  const out: { tokenId: number; symbol: string; name: string; topic: string; source: Topic['source']; volH1: number | null }[] = [];
  for (const c of coins) {
    const words = new Set([...wordsOf(c.name), ...wordsOf(c.symbol)]);
    const sym = c.symbol.toLowerCase();
    if (sym.length >= 3 && byWord.has(sym)) words.add(sym);
    let hit: Topic | undefined;
    for (const w of words) {
      const t = byWord.get(w);
      if (t && (!hit || t.weight > hit.weight)) hit = t;
    }
    if (hit) out.push({ tokenId: c.id, symbol: c.symbol, name: c.name, topic: hit.title, source: hit.source, volH1: c.volH1 });
  }
  return out.sort((a, b) => (b.volH1 ?? 0) - (a.volH1 ?? 0)).slice(0, max);
}

// ── collecting ───────────────────────────────────────────────────────────────

async function getJson(ctx: AppContext, url: string, timeoutMs = 30_000): Promise<unknown> {
  const res = await ctx.http(url, { headers: { accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const put = (db: Db) => db.prepare('INSERT OR REPLACE INTO pulse_world (kind, key, at, value, label, extra) VALUES (?, ?, ?, ?, ?, ?)');

/**
 * Ships: every chokepoint by day with its vessel types (PortWatch answers 2000 rows a page). The first time a year
 * and a bit (the screen weighs the last week against the year, as the fund's screen did), then the last three weeks.
 */
export async function collectShips(ctx: AppContext): Promise<number> {
  const typed = (ctx.db.prepare("SELECT COUNT(DISTINCT at) AS d FROM pulse_world WHERE kind = 'ship' AND extra LIKE '{%'").get() as { d: number }).d;
  const days = typed >= 300 ? 21 : 400;
  const since = new Date(ctx.clock.now().getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const base = 'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Chokepoints_Data/FeatureServer/0/query';
  const rows: ShipRow[] = [];
  const fields = ['date', 'portid', 'n_total', 'capacity', ...SHIP_TYPES.map((t) => t[1])].join(',');
  // in windows of 60 days (28 chokepoints × 60 < 2000 rows): this layer refuses paging by offset («Invalid URL»)
  const end = ctx.clock.now().getTime() + 86_400_000;
  // the server refuses about every other query at random («Invalid URL», HTTP 200): each window is tried three times;
  // a window that still fails does not stop the others, and the run after (20 minutes, see SOURCES) fills it in
  const failed: string[] = [];
  for (let a = Date.parse(since); a < end; a += 60 * 86_400_000) {
    const from = new Date(a).toISOString().slice(0, 10), to = new Date(Math.min(end, a + 60 * 86_400_000)).toISOString().slice(0, 10);
    const q = `${base}?where=${encodeURIComponent(`date >= DATE '${from}' AND date < DATE '${to}'`)}&outFields=${fields}&orderByFields=date+DESC&resultRecordCount=2000&returnGeometry=false&f=json`;
    let got: ShipRow[] | null = null;
    let why = '';
    for (let attempt = 0; attempt < 3 && got === null; attempt++) {
      if (attempt) await ctx.clock.wait(attempt * 2500);
      try {
        const j = (await getJson(ctx, q, 45_000)) as { error?: { message?: string } };
        // ArcGIS answers its errors with HTTP 200 and an error object: that is a failure, not «no ships»
        if (j?.error) why = j.error.message ?? 'ошибка';
        else got = parseShips(j);
        // a limit is not the random refusal: asking again in seconds only prolongs it, and the other windows wait too
        if (/too many requests/i.test(why)) break;
      } catch (e) {
        // a real failure (no answer, an HTTP error) is not the random refusal: no waiting for it
        why = (e as Error).message;
        break;
      }
    }
    if (got) rows.push(...got);
    else failed.push(`${from}…${to}: ${why}`);
    if (!got && /too many requests/i.test(why)) break;
  }
  if (!rows.length && failed.length) throw new Error(`PortWatch: ${failed[0]}`);
  if (failed.length) ctx.log.warn(`pulse: PortWatch — не пришли окна ${failed.join('; ')}`);
  const ins = put(ctx.db);
  ctx.db.transaction(() => {
    for (const r of rows) ins.run('ship', r.id, r.day, r.n, CHOKEPOINTS[r.id]!.name, JSON.stringify({ cap: r.capacity, ...r.types }));
  })();
  return rows.length;
}

export async function collectSky(ctx: AppContext): Promise<number> {
  const raw = await getJson(ctx, 'https://opensky-network.org/api/states/all', 60_000);
  const sky = parseSky(raw);
  keepSky(ctx, raw);
  if (!sky.total) throw new Error('OpenSky: пустой ответ');
  const at = nowIso(ctx.clock);
  const ins = put(ctx.db);
  ctx.db.transaction(() => {
    ins.run('sky', 'all', at, sky.total, 'в воздухе', JSON.stringify(sky.dots));
    for (const r of SKY_REGIONS) ins.run('sky', r.id, at, sky.regions[r.id] ?? 0, r.name, '');
  })();
  ctx.db.prepare("DELETE FROM pulse_world WHERE kind = 'sky' AND at < ?").run(new Date(ctx.clock.now().getTime() - 7 * 86_400_000).toISOString());
  // the dots of older counts are not drawn any more
  ctx.db.prepare("UPDATE pulse_world SET extra = '' WHERE kind = 'sky' AND key = 'all' AND at < ? AND extra <> ''").run(at);
  return sky.total;
}

export async function collectBets(ctx: AppContext): Promise<number> {
  const g = 'https://gamma-api.polymarket.com/events?active=true&closed=false&order=volume24hr&ascending=false';
  const crypto = parseBets(await getJson(ctx, `${g}&tag_slug=crypto&limit=30`), 'crypto', 8);
  const world = parseBets(await getJson(ctx, `${g}&limit=30`), 'world', 6).filter((b) => !crypto.some((c) => c.id === b.id));
  const at = nowIso(ctx.clock);
  const ins = put(ctx.db);
  ctx.db.transaction(() => {
    for (const b of [...crypto, ...world]) ins.run('bet', b.id, at, b.prob, b.question, JSON.stringify({ event: b.event, change: b.change, volume: b.volume, topic: b.topic }));
  })();
  ctx.db.prepare("DELETE FROM pulse_world WHERE kind = 'bet' AND at < ?").run(new Date(ctx.clock.now().getTime() - 14 * 86_400_000).toISOString());
  return crypto.length + world.length;
}

export async function collectAttention(ctx: AppContext): Promise<number> {
  // yesterday is published in the morning (UTC); until then the day before
  for (const back of [1, 2]) {
    const d = new Date(ctx.clock.now().getTime() - back * 86_400_000);
    const path = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
    let items: { title: string; views: number }[];
    try {
      items = parseAttention(await getJson(ctx, `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/${path}`));
    } catch {
      continue;
    }
    if (!items.length) continue;
    const day = d.toISOString().slice(0, 10);
    const ins = put(ctx.db);
    ctx.db.transaction(() => {
      for (const it of items) ins.run('attention', it.title, day, it.views, it.title, '');
    })();
    ctx.db.prepare("DELETE FROM pulse_world WHERE kind = 'attention' AND at < ?").run(new Date(ctx.clock.now().getTime() - 30 * 86_400_000).toISOString().slice(0, 10));
    return items.length;
  }
  throw new Error('Wikipedia: самые читаемые за вчера ещё не опубликованы');
}

// ── the board ───────────────────────────────────────────────────────────────

export interface WorldBoard {
  now: string;
  sessions: { id: string; name: string; fromH: number; toH: number; open: boolean }[];
  sol: { usd: number | null; trend: number | null; hours: number };
  fear: { value: number | null; label: string | null };
  ships: {
    id: string;
    name: string;
    lat: number;
    lon: number;
    day: string | null;
    n: number | null;
    avg: number | null;
    pct: number | null;
    spark: number[];
    /** the last 7 days against the year before them, as on the fund's screen */
    avg7: number | null;
    avgYear: number | null;
    pctYear: number | null;
    tankerPct: number | null;
    /** shares of each type over the last 7 days, % */
    types7: Partial<Record<ShipType, number>>;
    /** the last year, one value a day */
    year: number[];
  }[];
  sky: { at: string | null; total: number | null; pct: number | null; regions: { id: string; name: string; lat: number; lon: number; n: number }[]; spark: number[]; dots: [number, number][] };
  bets: BetRow[];
  attention: { day: string | null; items: { title: string; views: number }[] };
  heat: { lastHour: number; median: number | null; spark: number[] };
  narratives: ReturnType<typeof matchNarratives>;
  regimeInLab: number;
  /** what it all means for memecoins, in plain words */
  readings: string[];
}

/** a signed number with a true minus sign */
const sgn = (n: number): string => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0');
const pctOf = (a: number | null, b: number | null): number | null => (a === null || b === null || b === 0 ? null : Math.round((a / b - 1) * 1000) / 10);
const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

export function worldBoard(ctx: AppContext): WorldBoard {
  const db = ctx.db;
  const now = ctx.clock.now().getTime();
  const open = new Set(openSessions(now).map((s) => s.id));

  // ships: the latest day of each chokepoint against the 30 days before it
  const shipRows = db.prepare("SELECT key, at, value, extra FROM pulse_world WHERE kind = 'ship' ORDER BY at").all() as { key: string; at: string; value: number; extra: string }[];
  const byShip = new Map<string, { at: string; value: number; extra: string }[]>();
  for (const r of shipRows) (byShip.get(r.key) ?? byShip.set(r.key, []).get(r.key)!).push(r);
  const ships = Object.entries(CHOKEPOINTS).map(([id, c]) => {
    const rows = byShip.get(id) ?? [];
    const last = rows[rows.length - 1];
    const before = rows.slice(-31, -1).map((r) => r.value);
    const avg = before.length >= 7 ? before.reduce((s, x) => s + x, 0) / before.length : null;
    const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
    const r1 = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);
    const week = rows.slice(-7);
    const year = rows.slice(-372, -7);
    const avg7 = week.length >= 5 ? mean(week.map((r) => r.value)) : null;
    const avgYear = year.length >= 60 ? mean(year.map((r) => r.value)) : null;
    const typesOf = (r: { extra: string }): Partial<Record<ShipType, number>> => {
      try {
        const x = JSON.parse(r.extra) as Record<string, unknown>;
        return x && typeof x === 'object' ? (Object.fromEntries(SHIP_TYPES.filter(([k]) => typeof x[k] === 'number').map(([k]) => [k, x[k] as number])) as Partial<Record<ShipType, number>>) : {};
      } catch {
        return {};
      }
    };
    const weekTypes = week.map(typesOf);
    const sum7 = Object.fromEntries(SHIP_TYPES.map(([k]) => [k, weekTypes.reduce((s, t) => s + (t[k] ?? 0), 0)])) as Record<ShipType, number>;
    const all7 = Object.values(sum7).reduce((s, x) => s + x, 0);
    const types7: Partial<Record<ShipType, number>> = all7 > 0 ? Object.fromEntries(SHIP_TYPES.map(([k]) => [k, Math.round((sum7[k] / all7) * 100)])) : {};
    const tankYear = mean(year.map(typesOf).filter((t) => t.tanker !== undefined).map((t) => t.tanker!));
    const tank7 = mean(weekTypes.filter((t) => t.tanker !== undefined).map((t) => t.tanker!));
    return {
      id,
      name: c.name,
      lat: c.lat,
      lon: c.lon,
      day: last?.at ?? null,
      n: last?.value ?? null,
      avg: r1(avg),
      pct: pctOf(last?.value ?? null, avg),
      spark: rows.slice(-30).map((r) => r.value),
      avg7: r1(avg7),
      avgYear: r1(avgYear),
      pctYear: pctOf(avg7, avgYear),
      tankerPct: pctOf(tank7, tankYear),
      types7,
      year: rows.slice(-365).map((r) => r.value),
    };
  });

  // the sky: the latest count, its regions, and the last two days
  const skyAll = db.prepare("SELECT at, value, extra FROM pulse_world WHERE kind = 'sky' AND key = 'all' ORDER BY at DESC LIMIT 96").all() as { at: string; value: number; extra: string }[];
  const skyLast = skyAll[0];
  const regionRows = skyLast ? (db.prepare("SELECT key, value FROM pulse_world WHERE kind = 'sky' AND at = ? AND key <> 'all'").all(skyLast.at) as { key: string; value: number }[]) : [];
  let dots: [number, number][] = [];
  try {
    dots = skyLast?.extra ? (JSON.parse(skyLast.extra) as [number, number][]) : [];
  } catch {
    dots = [];
  }
  // a day ago, the same hour: the sky has its own day and night
  const dayAgo = skyAll.find((r) => Math.abs(now - 86_400_000 - Date.parse(r.at)) < 45 * 60_000);

  const betRows = db.prepare("SELECT key, value, label, extra FROM pulse_world WHERE kind = 'bet' AND at = (SELECT MAX(at) FROM pulse_world WHERE kind = 'bet')").all() as { key: string; value: number; label: string; extra: string }[];
  const bets: BetRow[] = betRows.map((r) => {
    let x: { event?: string; change?: number | null; volume?: number; topic?: BetRow['topic'] } = {};
    try {
      x = JSON.parse(r.extra) as typeof x;
    } catch {
      x = {};
    }
    return { id: r.key, question: r.label, event: x.event ?? '', prob: r.value, change: x.change ?? null, volume: x.volume ?? 0, topic: x.topic ?? 'world' };
  });

  const attDay = (db.prepare("SELECT MAX(at) AS d FROM pulse_world WHERE kind = 'attention'").get() as { d: string | null }).d;
  const attention = attDay ? (db.prepare("SELECT label AS title, value AS views FROM pulse_world WHERE kind = 'attention' AND at = ? ORDER BY value DESC LIMIT 30").all(attDay) as { title: string; views: number }[]) : [];

  // memecoin heat: new coins the collector saw an hour, the last two days
  const hours = db
    .prepare("SELECT strftime('%Y-%m-%dT%H', first_seen_at) AS h, COUNT(*) AS n FROM pulse_tokens WHERE first_seen_at >= ? GROUP BY h ORDER BY h")
    .all(new Date(now - 48 * 3_600_000).toISOString()) as { h: string; n: number }[];
  const spark = hours.map((h) => h.n);
  // an hour the collector was off or its source rested says nothing about the market: only the full hours are «usual»
  const full = spark.slice(0, -1).filter((n) => n >= Math.max(...spark) / 5);
  const lastHour = (db.prepare('SELECT COUNT(*) AS n FROM pulse_tokens WHERE first_seen_at >= ?').get(new Date(now - 3_600_000).toISOString()) as { n: number }).n;

  // topics of the day against the coins trading now
  const topics: Topic[] = [];
  attention.forEach((a, i) => wordsOf(a.title).forEach((w) => topics.push({ word: w, title: a.title, source: 'wiki', weight: 100 - i })));
  try {
    const news = db.prepare('SELECT title FROM pulse_news WHERE seen_at >= ? ORDER BY seen_at DESC LIMIT 80').all(new Date(now - 24 * 3_600_000).toISOString()) as { title: string }[];
    news.forEach((n) => wordsOf(n.title).forEach((w) => topics.push({ word: w, title: n.title, source: 'news', weight: 40 })));
  } catch {
    // no news table in an old database
  }
  bets.forEach((b) => wordsOf(b.event || b.question).forEach((w) => topics.push({ word: w, title: b.event || b.question, source: 'bets', weight: 30 })));
  const coins = db
    .prepare('SELECT id, symbol, name, vol_h1 AS volH1 FROM pulse_tokens WHERE updated_at >= ? AND rugged = 0 AND COALESCE(vol_h1, 0) >= 1000 ORDER BY vol_h1 DESC LIMIT 400')
    .all(new Date(now - 30 * 60_000).toISOString()) as { id: number; symbol: string; name: string; volH1: number | null }[];
  const narratives = matchNarratives(coins, topics);

  const macro = db.prepare('SELECT fear_greed, fg_label, sol_usd FROM pulse_macro ORDER BY at DESC LIMIT 1').get() as { fear_greed: number | null; fg_label: string | null; sol_usd: number | null } | undefined;
  const solTrend = solTrendAt(loadSolSeries(db), now);
  const regimeInLab = (db.prepare("SELECT COUNT(*) AS n FROM pulse_lab WHERE status IN ('shadow', 'admitted') AND (genome LIKE '%\"session\"%' OR genome LIKE '%\"sol\"%')").get() as { n: number }).n;

  const board: WorldBoard = {
    now: nowIso(ctx.clock),
    sessions: SESSIONS.map((s) => ({ id: s.id, name: s.name, fromH: s.fromH, toH: s.toH, open: open.has(s.id) })),
    sol: { usd: macro?.sol_usd ?? null, trend: solTrend === null ? null : Math.round(solTrend * 10) / 10, hours: SOL_HOURS },
    fear: { value: macro?.fear_greed ?? null, label: macro?.fg_label ?? null },
    ships,
    sky: {
      at: skyLast?.at ?? null,
      total: skyLast?.value ?? null,
      pct: pctOf(skyLast?.value ?? null, dayAgo?.value ?? null),
      regions: SKY_REGIONS.map((r) => ({ id: r.id, name: r.name, lat: r.lat, lon: r.lon, n: regionRows.find((x) => x.key === r.id)?.value ?? 0 })),
      spark: skyAll
        .slice(0, 48)
        .reverse()
        .map((r) => r.value),
      dots,
    },
    bets,
    attention: { day: attDay, items: attention },
    heat: { lastHour, median: median(full), spark },
    narratives,
    regimeInLab,
    readings: [],
  };
  board.readings = readingsOf(board);
  return board;
}

/** What the numbers mean for memecoins — plain, and honest about what does not move them. */
export function readingsOf(b: WorldBoard): string[] {
  const out: string[] = [];
  const awake = b.sessions.filter((s) => s.open).map((s) => s.name);
  const heat = b.heat.median ? Math.round((b.heat.lastHour / b.heat.median) * 100) : null;
  out.push(
    `Сейчас не спят: ${awake.length ? awake.join(', ') : 'тихие часы'}. Новых монет за час: ${b.heat.lastHour}${heat !== null ? ` (${heat}% от обычного часа за двое суток)` : ''} — это пульс самих мемкоинов, главный «мировой» показатель для нас.`,
  );
  if (b.sol.trend !== null)
    out.push(
      `SOL за ${b.sol.hours} ч: ${sgn(b.sol.trend)}%${b.sol.usd ? ` ($${b.sol.usd.toFixed(2)})` : ''} — ${b.sol.trend >= 1 ? 'прилив: на растущем SOL мемкоины Solana обычно живее' : b.sol.trend <= -1 ? 'отлив: на падающем SOL деньги уходят из мемкоинов первыми' : 'штиль'}.`,
    );
  if (b.fear.value !== null) out.push(`Страх/жадность: ${b.fear.value} (${b.fear.label ?? '—'}). ${b.fear.value <= 25 ? 'Крайний страх: объёмы тоньше, дольше держать рискованнее.' : b.fear.value >= 75 ? 'Жадность: легче разгоняются, резче падают.' : 'Середина.'}`);
  out.push(
    b.regimeInLab
      ? `Лаборатория уже проверяет вперёд ${b.regimeInLab} стратегий с условием мира (сессия или SOL): если условия важны, они поднимутся по лестнице сами.`
      : 'Лаборатория ищет стратегии с условием мира (сессия, SOL) — пока ни одна не прошла историю.',
  );
  if (b.narratives.length) out.push(`Темы дня в именах монет: ${b.narratives.slice(0, 4).map((n) => `${n.symbol} ↔ «${n.topic}»`).join(', ')} — нарратив разгоняет мемкоин быстрее всего, но и уходит быстро.`);
  const strange = b.ships.filter((s) => s.pct !== null && s.avg !== null && s.avg >= 5 && Math.abs(s.pct) >= 40).sort((x, y) => Math.abs(y.pct!) - Math.abs(x.pct!));
  if (strange.length)
    out.push(
      `Проливы: ${strange
        .slice(0, 3)
        .map((s) => `${s.name} ${sgn(s.pct!)}%`)
        .join(', ')} к средней за 30 дней. Это нефть и товары — на мемкоины в минутах не влияет, на настроение всего рынка — через недели.`,
    );
  const moved = b.bets.filter((x) => x.change !== null && Math.abs(x.change) >= 5).sort((x, y) => Math.abs(y.change!) - Math.abs(x.change!));
  if (moved.length) out.push(`Ставки сдвинулись за сутки: ${moved.slice(0, 2).map((x) => `«${x.question}» ${x.prob}% (${sgn(x.change!)})`).join('; ')}.`);
  return out;
}
