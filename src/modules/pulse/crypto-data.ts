import { Breather } from '@main/core/breathe';
import type { AppContext } from '@main/core/context';
import type { Db } from '@main/db/connection';
import { CRYPTO, PAIRS, futOf } from './crypto-config';

// The crypto lab's market data: hourly candles and funding from Binance's open data, held as series per pair.

const UA = 'S3X-REVERSE/0.1 (desktop app)';

const KLINES = 'https://data-api.binance.vision/api/v3/klines';

// ── candles ─────────────────────────────────────────────────────────────────

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/** Binance's klines answer, closed hours only. */
export function parseKlines(j: unknown, now: number): Candle[] {
  if (!Array.isArray(j)) return [];
  const out: Candle[] = [];
  for (const k of j as unknown[][]) {
    const t = Number(k[0]),
      closeT = Number(k[6]);
    const o = Number(k[1]),
      h = Number(k[2]),
      l = Number(k[3]),
      c = Number(k[4]),
      qv = Number(k[7]);
    if (![t, o, h, l, c].every(Number.isFinite) || closeT >= now || c <= 0) continue;
    out.push({ t, o, h, l, c, v: Number.isFinite(qv) ? qv : 0 });
  }
  return out;
}

/** New closed hours of every pair; the first runs fill two years back, a few pages at a time. */
export async function collectCandles(ctx: AppContext): Promise<number> {
  const db = ctx.db;
  const now = ctx.clock.now().getTime();
  const ins = db.prepare('INSERT OR REPLACE INTO pulse_bars (pair, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const last = db.prepare('SELECT MAX(t) AS t FROM pulse_bars WHERE pair = ?');
  let pages = 0,
    rows = 0;
  const failed: string[] = [];
  for (const pair of PAIRS) {
    let from = ((last.get(pair) as { t: number | null }).t ?? now - CRYPTO.historyDays * 86_400_000 - CRYPTO.hour) + CRYPTO.hour;
    try {
      while (pages < CRYPTO.pagesPerRun && from < now - CRYPTO.hour) {
        const res = await ctx.http(`${KLINES}?symbol=${pair}&interval=1h&limit=1000&startTime=${from}`, {
          headers: { accept: 'application/json', 'user-agent': UA },
          signal: AbortSignal.timeout(30_000),
        });
        pages += 1;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const got = parseKlines(await res.json(), now);
        if (!got.length) break;
        db.transaction(() => {
          for (const k of got) ins.run(pair, k.t, k.o, k.h, k.l, k.c, k.v);
        })();
        rows += got.length;
        from = got[got.length - 1]!.t + CRYPTO.hour;
        if (got.length < 1000) break;
      }
    } catch (e) {
      // one pair that fails does not stop the others
      failed.push(`${pair}: ${(e as Error).message}`);
    }
  }
  if (rows) series.clear();
  if (failed.length === PAIRS.length) throw new Error(`Binance: ${failed[0]}`);
  if (failed.length) ctx.log.warn(`pulse: крипта — ${failed.join('; ')}`);
  return rows;
}

// ── indicators (per pair, kept while the candles stay the same) ─────────────

export interface Series {
  pair: string;
  t: Float64Array;
  o: Float64Array;
  h: Float64Array;
  l: Float64Array;
  c: Float64Array;
  v: Float64Array;
  cache: Map<string, Float64Array>;
  /** the perpetual's funding in force at each hour, % per 8 h (NaN where unknown) */
  fund?: Float64Array;
}

const series = new Map<string, Series>();

export function toSeries(pair: string, cs: Candle[]): Series {
  const f = (k: keyof Candle) => Float64Array.from(cs, (x) => x[k]);
  return {
    pair,
    t: f('t'),
    o: f('o'),
    h: f('h'),
    l: f('l'),
    c: f('c'),
    v: f('v'),
    cache: new Map(),
  };
}

function seriesOfPair(db: Db, pair: string): Series | null {
  const cs = db.prepare('SELECT t, o, h, l, c, v FROM pulse_bars WHERE pair = ? ORDER BY t').all(pair) as Candle[];
  if (cs.length <= 300) return null;
  const s = toSeries(pair, cs);
  const f = db.prepare('SELECT t, rate FROM pulse_funding WHERE pair = ? ORDER BY t').all(pair) as { t: number; rate: number }[];
  if (f.length) s.fund = alignFunding(s.t, f);
  return s;
}

export function loadSeries(db: Db): Series[] {
  if (series.size) return [...series.values()];
  for (const pair of PAIRS) {
    const s = seriesOfPair(db, pair);
    if (s) series.set(pair, s);
  }
  return [...series.values()];
}

let warming: Promise<Series[]> | null = null;

/**
 * The two years of every pair, loaded pair by pair with a turn for the rest of REVERSE between them (the
 * speedometer: after each new hourly candle the whole load held REVERSE for 0.5–2.2 s in one piece). The jobs await this
 * first; the screen's synchronous loadSeries then finds the cache warm.
 */
export async function warmSeries(db: Db): Promise<Series[]> {
  if (series.size) return [...series.values()];
  if (warming) return warming;
  warming = (async () => {
    const air = new Breather();
    const got = new Map<string, Series>();
    for (const pair of PAIRS) {
      await air.breathe();
      const s = seriesOfPair(db, pair);
      if (s) got.set(pair, s);
    }
    // a new candle may have cleared the cache meanwhile: what was read is still whole, the next step reloads
    if (!series.size) for (const [k, v] of got) series.set(k, v);
    return [...got.values()];
  })();
  try {
    return await warming;
  } finally {
    warming = null;
  }
}

/** The funding in force at each hour: the latest settled rate at or before it (NaN before the first). */
export function alignFunding(t: Float64Array, f: { t: number; rate: number }[]): Float64Array {
  const out = new Float64Array(t.length).fill(NaN);
  let j = -1;
  for (let i = 0; i < t.length; i++) {
    while (j + 1 < f.length && f[j + 1]!.t <= t[i]! + CRYPTO.hour) j++;
    if (j >= 0 && t[i]! - f[j]!.t < 9 * CRYPTO.hour) out[i] = f[j]!.rate;
  }
  return out;
}

/**
 * Funding of the perpetuals (from what the fund's crypto pages watch): every 8 hours the side that
 * crowds pays the other. Binance's open data, two years back, then the new ones. Rates kept in % per 8 h.
 */
export async function collectFunding(ctx: AppContext): Promise<number> {
  const db = ctx.db;
  const now = ctx.clock.now().getTime();
  const ins = db.prepare('INSERT OR REPLACE INTO pulse_funding (pair, t, rate) VALUES (?, ?, ?)');
  const last = db.prepare('SELECT MAX(t) AS t FROM pulse_funding WHERE pair = ?');
  let pages = 0,
    rows = 0;
  const failed: string[] = [];
  for (const pair of PAIRS) {
    let from = ((last.get(pair) as { t: number | null }).t ?? now - CRYPTO.historyDays * 86_400_000) + 1;
    try {
      while (pages < CRYPTO.pagesPerRun && from < now - 8 * CRYPTO.hour) {
        const res = await ctx.http(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${futOf(pair)}&startTime=${from}&limit=1000`, { headers: { accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(30_000) });
        pages += 1;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const got = ((await res.json()) as { fundingTime?: number; fundingRate?: string }[])
          .map((x) => ({ t: Number(x.fundingTime), rate: Number(x.fundingRate) * 100 }))
          .filter((x) => Number.isFinite(x.t) && Number.isFinite(x.rate));
        if (!got.length) break;
        db.transaction(() => {
          for (const x of got) ins.run(pair, x.t, x.rate);
        })();
        rows += got.length;
        from = got[got.length - 1]!.t + 1;
        if (got.length < 1000) break;
      }
    } catch (e) {
      failed.push(`${pair}: ${(e as Error).message}`);
    }
  }
  if (rows) series.clear();
  if (failed.length === PAIRS.length) throw new Error(`Binance funding: ${failed[0]}`);
  return rows;
}

export const forgetCryptoCache = (): void => series.clear();
