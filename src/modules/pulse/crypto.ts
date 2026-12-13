import { Breather } from '@main/core/breathe';
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import { luckBar, pctStats } from './lab';
import { SESSIONS, inSession } from './regime';

/**
 * «Крипта» (30.11 evening, Lelouch: «сделай так, чтобы учились торговать не только на мемкоинах, а просто на крипте
 * тоже… это займёт дольше времени»). The big coins, where the edges are thin and the costs bite: a lab of its own,
 * apart from the memecoin one and touching none of its traders.
 *
 * Data: hourly candles of 12 large pairs from Binance's open market data (data-api.binance.vision, no key), two years
 * back, then every new hour. Strategies: trend (a fast average crossing a slow one), breakout (the close beyond the
 * last N hours' range), mean reversion (RSI stretched), momentum (the move of the last N hours past a threshold) —
 * long or short, with filters (BTC above or below its 200-hour average, a volume spike, a session), exits by take
 * profit, stop, trailing stop and time. Every trade pays 0.3 % (0.1 % a side and slippage). Shorts are counted as on a
 * perpetual without funding — they are learning trades, not orders.
 *
 * The honest gate, as in the memecoin lab: learned on the older 70 % of the history, it must also earn on the newer
 * 30 % it never saw; then it trades forward on new candles with rules fixed before those candles existed, and only a
 * forward result above the luck bar (the best of N pure-luck strategies) lets it near the demo account.
 */

// 24 liquid pairs with two years of history (30.11 evening: twice the pairs → twice the learning trades a day, so a
// strategy's forward record grows twice as fast)
export const PAIRS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'AVAXUSDT',
  'LINKUSDT',
  'LTCUSDT',
  'DOTUSDT',
  'TRXUSDT',
  'SUIUSDT',
  'NEARUSDT',
  'APTUSDT',
  'ARBUSDT',
  'OPUSDT',
  'ATOMUSDT',
  'BCHUSDT',
  'ETCUSDT',
  'FILUSDT',
  'INJUSDT',
  'UNIUSDT',
  'AAVEUSDT',
] as const;
export const CRYPTO = {
  hour: 3_600_000,
  historyDays: 730,
  /** % a trade pays in and out */
  costPct: 0.3,
  /** share of the history the search learns on (by time) */
  trainShare: 0.7,
  /** requests to the exchange per run, so the first fill is gentle */
  pagesPerRun: 60,
  budgetMs: 800,
  shadow: {
    minIs: 40,
    minOos: 20,
    minIsZ: 1.5,
    minOosZ: 1.0,
    max: 30,
    minFolds: 3,
    minBreadth: 0.45,
  },
  /** no cap on how many (04.12): every one that passes the forward test is admitted */
  admit: { minFwd: 30 },
  giveUpFwd: 200,
  keepTried: 1500,
};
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

function loadSeries(db: Db): Series[] {
  if (series.size) return [...series.values()];
  for (const pair of PAIRS) {
    const s = seriesOfPair(db, pair);
    if (s) series.set(pair, s);
  }
  return [...series.values()];
}

let warming: Promise<Series[]> | null = null;
/**
 * The two years of 24 pairs, loaded pair by pair with a turn for the rest of REVERSE between them (13.12, the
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
 * Funding of the perpetuals (30.11 night, from what the fund's crypto pages watch): every 8 hours the side that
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
        const res = await ctx.http(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${pair}&startTime=${from}&limit=1000`, { headers: { accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(30_000) });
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

const memo = (s: Series, key: string, make: () => Float64Array) => s.cache.get(key) ?? s.cache.set(key, make()).get(key)!;

export const ema = (x: Float64Array, n: number): Float64Array => {
  const out = new Float64Array(x.length);
  const k = 2 / (n + 1);
  let e = x[0] ?? 0;
  for (let i = 0; i < x.length; i++) out[i] = e = i ? x[i]! * k + e * (1 - k) : x[0]!;
  return out;
};
export const rsi = (c: Float64Array, n = 14): Float64Array => {
  const out = new Float64Array(c.length).fill(50);
  let up = 0,
    dn = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i]! - c[i - 1]!;
    const u = Math.max(d, 0),
      w = Math.max(-d, 0);
    if (i <= n) {
      up += u / n;
      dn += w / n;
    } else {
      up = (up * (n - 1) + u) / n;
      dn = (dn * (n - 1) + w) / n;
    }
    out[i] = dn === 0 ? 100 : 100 - 100 / (1 + up / dn);
  }
  return out;
};
/** the highest high (or lowest low) of the n hours before i, not counting i */
const rolling = (x: Float64Array, n: number, max: boolean): Float64Array => {
  const out = new Float64Array(x.length).fill(NaN);
  const q: number[] = [];
  for (let i = 0; i < x.length; i++) {
    if (i >= n) out[i] = x[q[0]!]!;
    while (q.length && (max ? x[q[q.length - 1]!]! <= x[i]! : x[q[q.length - 1]!]! >= x[i]!)) q.pop();
    q.push(i);
    if (q[0]! <= i - n) q.shift();
  }
  return out;
};
const avg = (x: Float64Array, n: number): Float64Array => {
  const out = new Float64Array(x.length);
  let s = 0;
  for (let i = 0; i < x.length; i++) {
    s += x[i]!;
    if (i >= n) s -= x[i - n]!;
    out[i] = s / Math.min(i + 1, n);
  }
  return out;
};

/** the standard deviation of the last n closes */
const stdev = (x: Float64Array, n: number): Float64Array => {
  const out = new Float64Array(x.length);
  let s = 0,
    s2 = 0;
  for (let i = 0; i < x.length; i++) {
    s += x[i]!;
    s2 += x[i]! * x[i]!;
    if (i >= n) {
      s -= x[i - n]!;
      s2 -= x[i - n]! * x[i - n]!;
    }
    const k = Math.min(i + 1, n);
    out[i] = Math.sqrt(Math.max(0, s2 / k - (s / k) ** 2));
  }
  return out;
};
/** the average true range (Wilder), in price */
export const atrOf = (s: { h: Float64Array; l: Float64Array; c: Float64Array }, n = 14): Float64Array => {
  const out = new Float64Array(s.c.length);
  let a = 0;
  for (let i = 0; i < s.c.length; i++) {
    const tr = i ? Math.max(s.h[i]! - s.l[i]!, Math.abs(s.h[i]! - s.c[i - 1]!), Math.abs(s.l[i]! - s.c[i - 1]!)) : s.h[i]! - s.l[i]!;
    a = i < n ? (a * i + tr) / (i + 1) : (a * (n - 1) + tr) / n;
    out[i] = a;
  }
  return out;
};

/**
 * The z of daily results (30.11 night): 24 coins move with BTC, so the trades of one day are not 24 separate pieces of
 * evidence. The trades are summed by the day they opened and the z is of those days — an honest measure, not inflated.
 */
export function dayZ(trades: { entryT: number; ret: number | null }[]): number | null {
  const days = new Map<number, number>();
  for (const x of trades) if (x.ret !== null) days.set(Math.floor(x.entryT / 86_400_000), (days.get(Math.floor(x.entryT / 86_400_000)) ?? 0) + x.ret);
  if (days.size < 5) return null;
  return pctStats([...days.values()]).z;
}

// ── strategies ──────────────────────────────────────────────────────────────

export type CFamily = 'trend' | 'breakout' | 'meanrev' | 'momentum' | 'squeeze' | 'pullback';
export interface CGenome {
  fam: CFamily;
  side: 'long' | 'short';
  /** trend: fast average · breakout: hours of the range · meanrev: RSI level · momentum: hours looked back ·
   *  squeeze: hours the bands are compared over · pullback: the RSI level it comes back up through */
  a: number;
  /** trend: slow average · meanrev: trend filter average (0 none) · momentum: threshold % · pullback: the trend's average */
  b: number;
  /** 1 only while BTC is above its 200-hour average, −1 only below, 0 any */
  btc: number;
  /** a volume spike over the 20-hour average, × (0 none) */
  vol: number;
  /** a session index (SESSIONS), −1 any */
  session: number;
  tp: number;
  sl: number;
  trail: number;
  hold: number;
  /** the stop in ATRs instead of % (the same rule fits BTC and DOGE), the target then 2× the stop; absent = % stop */
  atr?: number;
  /** the perpetual's funding at the entry: 1 hot (> 0.03 % / 8 h, the longs crowd), −1 negative (shorts pay), 2 calm; absent = any */
  fund?: number;
}

export const CP = {
  fam: ['trend', 'breakout', 'meanrev', 'momentum', 'squeeze', 'pullback'] as const,
  a: {
    trend: [8, 12, 20, 50],
    breakout: [12, 24, 48, 96, 168],
    meanrev: [20, 25, 30, 35],
    momentum: [6, 12, 24, 72],
    squeeze: [60, 120, 240],
    pullback: [35, 40, 45],
  } as Record<CFamily, number[]>,
  b: {
    trend: [26, 50, 100, 200],
    breakout: [0],
    meanrev: [0, 50, 200],
    momentum: [1, 2, 3, 5, 8],
    squeeze: [0],
    pullback: [100, 200],
  } as Record<CFamily, number[]>,
  btc: [0, 0, 1, -1],
  vol: [0, 0, 1.5, 2, 3],
  session: [-1, -1, -1, 0, 1, 2],
  tp: [0, 1, 2, 3, 5, 8, 12],
  sl: [1, 2, 3, 5, 8, 12],
  trail: [0, 0, 2, 3, 5],
  hold: [6, 12, 24, 48, 96, 168],
  atr: [0, 0, 1.5, 2, 3],
  fund: [0, 0, 0, 1, -1, 2],
};
const pickOf = <T>(xs: readonly T[], rnd: () => number): T => xs[Math.floor(rnd() * xs.length)]!;

export function randomCGenome(rnd: () => number): CGenome {
  const fam = pickOf(CP.fam, rnd);
  let a = pickOf(CP.a[fam], rnd),
    b = pickOf(CP.b[fam], rnd);
  if (fam === 'trend' && b <= a) b = CP.b.trend.find((x) => x > a) ?? 200;
  return {
    fam,
    side: rnd() < 0.5 ? 'long' : 'short',
    a,
    b,
    btc: pickOf(CP.btc, rnd),
    vol: pickOf(CP.vol, rnd),
    session: pickOf(CP.session, rnd),
    tp: pickOf(CP.tp, rnd),
    sl: pickOf(CP.sl, rnd),
    trail: pickOf(CP.trail, rnd),
    hold: pickOf(CP.hold, rnd),
    ...(() => {
      const atr = pickOf(CP.atr, rnd);
      return atr ? { atr } : {};
    })(),
    ...(() => {
      const fund = pickOf(CP.fund, rnd);
      return fund ? { fund } : {};
    })(),
  };
}

/** The entry of one, the exit of the other (30.11 night). */
export function crossC(a: CGenome, b: CGenome): CGenome {
  const g: CGenome = { ...a, tp: b.tp, sl: b.sl, trail: b.trail, hold: b.hold };
  if (b.atr) g.atr = b.atr;
  else delete g.atr;
  return g;
}

/** One gene changed (the parameter next to it, mostly). */
export function mutateC(g0: CGenome, rnd: () => number): CGenome {
  const g = { ...g0 };
  const near = (xs: readonly number[], x: number) => {
    const i = Math.max(0, xs.indexOf(x));
    return xs[Math.max(0, Math.min(xs.length - 1, i + (rnd() < 0.5 ? -1 : 1)))]!;
  };
  switch (Math.floor(rnd() * 11)) {
    case 0:
      g.a = near(CP.a[g.fam], g.a);
      break;
    case 1:
      g.b = near(CP.b[g.fam], g.b);
      break;
    case 2:
      g.btc = pickOf(CP.btc, rnd);
      break;
    case 3:
      g.vol = pickOf(CP.vol, rnd);
      break;
    case 4:
      g.session = pickOf(CP.session, rnd);
      break;
    case 5:
      g.tp = near(CP.tp, g.tp);
      break;
    case 6:
      g.sl = near(CP.sl, g.sl);
      break;
    case 7:
      g.trail = pickOf(CP.trail, rnd);
      break;
    case 8:
      g.hold = near(CP.hold, g.hold);
      break;
    case 9: {
      const atr = pickOf(CP.atr, rnd);
      if (atr) g.atr = atr;
      else delete g.atr;
      const fund = rnd() < 0.5 ? pickOf(CP.fund, rnd) : g.fund ?? 0;
      if (fund) g.fund = fund;
      else delete g.fund;
      break;
    }
    default:
      g.side = g.side === 'long' ? 'short' : 'long';
  }
  if (g.fam === 'trend' && g.b <= g.a) g.b = CP.b.trend.find((x) => x > g.a) ?? 200;
  return g;
}

export const cGenomeId = (g: CGenome): string => {
  const s = JSON.stringify([g.fam, g.side, g.a, g.b, g.btc, g.vol, g.session, g.tp, g.sl, g.trail, g.hold, ...(g.atr ? [g.atr] : []), ...(g.fund ? ['f', g.fund] : [])]);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `c${(h >>> 0).toString(36)}`;
};

const SESSION_NAME = ['Азия', 'Европа', 'США'];
export function cName(g: CGenome): string {
  const side = g.side === 'long' ? 'лонг' : 'шорт';
  const core =
    g.fam === 'trend'
      ? `Тренд EMA ${g.a}/${g.b}`
      : g.fam === 'breakout'
        ? `Пробой ${g.a} ч`
        : g.fam === 'meanrev'
          ? `Возврат RSI ${g.side === 'long' ? g.a : 100 - g.a}${g.b ? ` · EMA ${g.b}` : ''}`
          : g.fam === 'momentum'
            ? `Импульс ${g.a} ч ${g.b}%`
            : g.fam === 'squeeze'
              ? `Сжатие полос ${g.a} ч → пробой`
              : `Откат в тренде EMA ${g.b} · RSI ${g.side === 'long' ? g.a : 100 - g.a}`;
  const extra = [
    g.btc === 1 ? 'BTC↑' : g.btc === -1 ? 'BTC↓' : '',
    g.vol ? `объём ×${g.vol}` : '',
    g.session >= 0 ? SESSION_NAME[g.session]! : '',
    g.fund === 1 ? 'фандинг > 0,03%' : g.fund === -1 ? 'фандинг < 0' : g.fund === 2 ? 'фандинг спокойный' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const exit = g.atr
    ? `стоп ${g.atr}×ATR${g.tp ? ' · цель 2:1' : ''}${g.trail ? ` · трейл ${g.trail}` : ''} · ${g.hold} ч`
    : `${g.tp ? `+${g.tp}` : 'без цели'}/−${g.sl}${g.trail ? ` · трейл ${g.trail}` : ''} · ${g.hold} ч`;
  return `${core} · ${side}${extra ? ` · ${extra}` : ''} · ${exit}`;
}

// ── the simulation ──────────────────────────────────────────────────────────

export interface CTrade {
  pair: string;
  side: 'long' | 'short';
  entryT: number;
  entry: number;
  exitT: number | null;
  exit: number | null;
  ret: number | null;
  reason: string;
}

/** Whether the genome enters at the close of hour i. */
function entryAt(g: CGenome, s: Series, i: number, btcUp: ((t: number) => number) | null): boolean {
  const long = g.side === 'long';
  const c = s.c;
  if (g.fam === 'trend') {
    const f = memo(s, `e${g.a}`, () => ema(c, g.a)),
      sl = memo(s, `e${g.b}`, () => ema(c, g.b));
    const now = f[i]! - sl[i]!,
      before = f[i - 1]! - sl[i - 1]!;
    if (!(long ? now > 0 && before <= 0 : now < 0 && before >= 0)) return false;
  } else if (g.fam === 'breakout') {
    const r = long ? memo(s, `hi${g.a}`, () => rolling(s.h, g.a, true)) : memo(s, `lo${g.a}`, () => rolling(s.l, g.a, false));
    const prev = long ? memo(s, `hi${g.a}`, () => rolling(s.h, g.a, true)) : memo(s, `lo${g.a}`, () => rolling(s.l, g.a, false));
    if (!Number.isFinite(r[i]!) || !Number.isFinite(prev[i - 1]!)) return false;
    if (!(long ? c[i]! > r[i]! && c[i - 1]! <= prev[i - 1]! : c[i]! < r[i]! && c[i - 1]! >= prev[i - 1]!)) return false;
  } else if (g.fam === 'meanrev') {
    const R = memo(s, 'rsi', () => rsi(c));
    const lvl = long ? g.a : 100 - g.a;
    if (!(long ? R[i]! < lvl && R[i - 1]! >= lvl : R[i]! > lvl && R[i - 1]! <= lvl)) return false;
    if (g.b) {
      const e = memo(s, `e${g.b}`, () => ema(c, g.b));
      if (long ? c[i]! < e[i]! : c[i]! > e[i]!) return false;
    }
  } else if (g.fam === 'momentum') {
    if (i < g.a + 1) return false;
    const m = (c[i]! / c[i - g.a]! - 1) * 100,
      m0 = (c[i - 1]! / c[i - 1 - g.a]! - 1) * 100;
    if (!(long ? m > g.b && m0 <= g.b : m < -g.b && m0 >= -g.b)) return false;
  } else if (g.fam === 'squeeze') {
    // the bands drawn in tight (the narrowest of the last `a` hours, or near it), then the close breaks out of them
    const mid = memo(s, 'sma20', () => avg(c, 20)),
      sd = memo(s, 'sd20', () => stdev(c, 20));
    const w = memo(s, 'bw20', () => Float64Array.from(mid, (m, k) => (m > 0 ? (4 * sd[k]!) / m : 0)));
    const minW = memo(s, `bwmin${g.a}`, () => rolling(w, g.a, false));
    if (!Number.isFinite(minW[i - 1]!) || w[i - 1]! > minW[i - 1]! * 1.15) return false;
    const up = (k: number) => mid[k]! + 2 * sd[k]!,
      dn = (k: number) => mid[k]! - 2 * sd[k]!;
    if (!(long ? c[i]! > up(i) && c[i - 1]! <= up(i - 1) : c[i]! < dn(i) && c[i - 1]! >= dn(i - 1))) return false;
  } else {
    // a pullback in a trend: above the trend's average, the RSI dipped under the level and comes back up through it
    const e = memo(s, `e${g.b}`, () => ema(c, g.b));
    const R = memo(s, 'rsi', () => rsi(c));
    const lvl = long ? g.a : 100 - g.a;
    if (long ? c[i]! < e[i]! : c[i]! > e[i]!) return false;
    if (!(long ? R[i - 1]! < lvl && R[i]! >= lvl : R[i - 1]! > lvl && R[i]! <= lvl)) return false;
  }
  if (g.vol) {
    const va = memo(s, 'v20', () => avg(s.v, 20));
    if (!(s.v[i]! > g.vol * va[i - 1]!)) return false;
  }
  if (g.btc && btcUp) {
    const up = btcUp(s.t[i]!);
    if (up === 0 || up !== g.btc) return false;
  }
  if (g.session >= 0 && !inSession(s.t[i]! + 3_600_000, SESSIONS[g.session]!)) return false;
  if (g.fund) {
    const f = s.fund?.[i];
    if (f === undefined || !Number.isFinite(f)) return false;
    if (g.fund === 1 ? !(f > 0.03) : g.fund === -1 ? !(f < 0) : !(f >= 0 && f <= 0.03)) return false;
  }
  return true;
}

/** Where the trade that opened at the start of hour j ends (conservative: within an hour the stop comes before the target). */
function exitFrom(g: CGenome, s: Series, j: number): { k: number; price: number; reason: string } | null {
  const long = g.side === 'long';
  const entry = s.o[j]!;
  // the stop in ATRs (measured on the hour before the entry), the target twice as far; or both in %
  const atrD = g.atr ? g.atr * memo(s, 'atr14', () => atrOf(s))[j - 1]! : 0;
  const stop0 = atrD ? (long ? entry - atrD : entry + atrD) : long ? entry * (1 - g.sl / 100) : entry * (1 + g.sl / 100);
  const target = g.tp ? (atrD ? (long ? entry + 2 * atrD : entry - 2 * atrD) : long ? entry * (1 + g.tp / 100) : entry * (1 - g.tp / 100)) : null;
  let peak = entry;
  for (let k = j; k < s.t.length; k++) {
    const trail = g.trail ? (long ? peak * (1 - g.trail / 100) : peak * (1 + g.trail / 100)) : null;
    const stop = trail === null ? stop0 : long ? Math.max(stop0, trail) : Math.min(stop0, trail);
    if (long ? s.l[k]! <= stop : s.h[k]! >= stop) {
      const price = long ? Math.min(stop, s.o[k]!) : Math.max(stop, s.o[k]!);
      return {
        k,
        price,
        reason: trail !== null && stop === trail ? 'трейл' : 'стоп',
      };
    }
    if (target !== null && (long ? s.h[k]! >= target : s.l[k]! <= target))
      return {
        k,
        price: long ? Math.max(target, s.o[k]!) : Math.min(target, s.o[k]!),
        reason: 'цель',
      };
    peak = long ? Math.max(peak, s.h[k]!) : Math.min(peak, s.l[k]!);
    if (k - j + 1 >= g.hold) return { k, price: s.c[k]!, reason: 'время' };
  }
  return null;
}

/** Every trade of the genome on these pairs from `from` on (one at a time per pair); an open one has no exit yet. */
export function simulate(g: CGenome, all: Series[], from = 0): CTrade[] {
  const btc = all.find((s) => s.pair === 'BTCUSDT');
  let btcUp: ((t: number) => number) | null = null;
  if (btc && g.btc) {
    const e = memo(btc, 'e200', () => ema(btc.c, 200));
    const idx = new Map<number, number>();
    btc.t.forEach((t, i) => idx.set(t, i));
    btcUp = (t) => {
      const i = idx.get(t);
      return i === undefined || i < 200 ? 0 : btc.c[i]! > e[i]! ? 1 : -1;
    };
  }
  const out: CTrade[] = [];
  for (const s of all) {
    const n = s.t.length;
    let i = Math.max(201, lowerBound(s.t, from));
    while (i < n - 1) {
      if (!entryAt(g, s, i, btcUp)) {
        i++;
        continue;
      }
      const j = i + 1;
      const x = exitFrom(g, s, j);
      const entry = s.o[j]!;
      if (!x) {
        out.push({
          pair: s.pair,
          side: g.side,
          entryT: s.t[j]!,
          entry,
          exitT: null,
          exit: null,
          ret: null,
          reason: 'открыта',
        });
        break;
      }
      const raw = g.side === 'long' ? (x.price / entry - 1) * 100 : (1 - x.price / entry) * 100;
      out.push({
        pair: s.pair,
        side: g.side,
        entryT: s.t[j]!,
        entry,
        exitT: s.t[x.k]! + CRYPTO.hour,
        exit: x.price,
        ret: Math.round((raw - CRYPTO.costPct) * 100) / 100,
        reason: x.reason,
      });
      i = x.k + 1;
    }
  }
  return out;
}
const lowerBound = (t: Float64Array, x: number) => {
  let lo = 0,
    hi = t.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (t[m]! < x) lo = m + 1;
    else hi = m;
  }
  return lo;
};

// ── the lab ─────────────────────────────────────────────────────────────────

export interface CJudged {
  is: ReturnType<typeof pctStats>;
  oos: ReturnType<typeof pctStats>;
  /** of the four quarters of the history, how many it earned in (with at least 5 trades there) */
  folds: number;
  /** the share of pairs (with trades) it earned on */
  breadth: number;
  score: number;
  passes: boolean;
}

export function judgeC(g: CGenome, all: Series[]): CJudged {
  const t0 = Math.min(...all.map((s) => s.t[201] ?? Infinity));
  const t1 = Math.max(...all.map((s) => s.t[s.t.length - 1] ?? 0));
  const split = t0 + (t1 - t0) * CRYPTO.trainShare;
  const trades = simulate(g, all).filter((x) => x.ret !== null);
  const isT = trades.filter((x) => x.entryT < split),
    oosT = trades.filter((x) => x.entryT >= split);
  // n and the mean are per trade; the z is per day (dayZ): what one market day gave counts once
  const is = { ...pctStats(isT.map((x) => x.ret!)), z: dayZ(isT) };
  const oos = { ...pctStats(oosT.map((x) => x.ret!)), z: dayZ(oosT) };
  // 30.11 evening, sharper: one good stretch of the market is not an edge — it must earn in at least 3 of the 4
  // quarters of the history and on a fair share of the coins, not on one coin's run
  const q = (t1 - t0) / 4;
  let folds = 0;
  for (let f = 0; f < 4; f++) {
    const xs = trades.filter((x) => x.entryT >= t0 + f * q && x.entryT < t0 + (f + 1) * q).map((x) => x.ret!);
    if (xs.length >= 5 && xs.reduce((a, b) => a + b, 0) > 0) folds++;
  }
  const byPair = new Map<string, number>();
  for (const x of trades) byPair.set(x.pair, (byPair.get(x.pair) ?? 0) + x.ret!);
  const breadth = byPair.size ? [...byPair.values()].filter((v) => v > 0).length / byPair.size : 0;
  const sh = CRYPTO.shadow;
  const passes =
    is.n >= sh.minIs && oos.n >= sh.minOos && (is.mean ?? 0) > 0 && (oos.mean ?? 0) > 0 && (is.z ?? 0) >= sh.minIsZ && (oos.z ?? 0) >= sh.minOosZ && folds >= sh.minFolds && breadth >= sh.minBreadth;
  // a handful of trades proves nothing: their z is noise (3 equal returns give a z in the millions), so they score low
  const zOf = (st: typeof is, min: number) => (st.n >= min ? Math.max(-5, Math.min(st.z ?? -5, 6)) : -5);
  const score = Math.round((zOf(oos, 10) + 0.5 * Math.min(zOf(is, 20), 4)) * 100) / 100;
  return {
    is,
    oos,
    folds,
    breadth: Math.round(breadth * 100) / 100,
    score: Math.round((score + 0.25 * folds + breadth) * 100) / 100,
    passes,
  };
}

const TRIED_KEY = 'pulse.crypto.tried';
const count = (db: Db, st: string) => (db.prepare('SELECT COUNT(*) AS n FROM pulse_crypto_lab WHERE status = ?').get(st) as { n: number }).n;

/** One step of the search: new strategies (random, or a change of a good one) judged on the history. */
export async function cryptoLabStep(ctx: AppContext, rnd: () => number = Math.random): Promise<{ tried: number; shadow: number }> {
  const db = ctx.db;
  const all = await warmSeries(db);
  const nowMs = ctx.clock.now().getTime();
  // judged only on the whole history: while the first fill still runs (about an hour), the search waits
  if (all.length < PAIRS.length - 2 || all.some((x) => x.t[x.t.length - 1]! < nowMs - 4 * CRYPTO.hour)) return { tried: 0, shadow: 0 };
  const at = nowIso(ctx.clock);
  const best = db.prepare('SELECT genome FROM pulse_crypto_lab WHERE score IS NOT NULL ORDER BY score DESC LIMIT 40').all() as { genome: string }[];
  const known = db.prepare('SELECT 1 FROM pulse_crypto_lab WHERE id = ?');
  const ins = db.prepare(
    'INSERT INTO pulse_crypto_lab (id, name, genome, status, is_n, is_mean, is_z, oos_n, oos_mean, oos_z, score, shadow_at, created_at, judged_at, why) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  let tried = 0,
    shadow = 0;
  let free = CRYPTO.shadow.max - count(db, 'shadow') - count(db, 'admitted');
  // the budget counts the search's own time only: between strategies the rest of REVERSE gets a turn every ~30 ms
  // (13.12: the search held REVERSE for 0.8–1.4 s every two minutes — the window and the jobs stood)
  const air = new Breather();
  while (air.own() < CRYPTO.budgetMs && tried < 60) {
    await air.breathe();
    const parent = () => JSON.parse(best[Math.floor(rnd() * best.length)]!.genome) as CGenome;
    const roll = rnd();
    const g = best.length >= 2 && roll < 0.15 ? crossC(parent(), parent()) : best.length && roll < 0.55 ? mutateC(parent(), rnd) : randomCGenome(rnd);
    const id = cGenomeId(g);
    if (known.get(id)) continue;
    const j = judgeC(g, all);
    tried++;
    const toShadow = j.passes && free > 0;
    if (toShadow) {
      free--;
      shadow++;
    }
    const why = toShadow
      ? `история: ${j.is.n} сделок, ${j.is.mean}% в среднем (${j.is.z} ст. ош.); на новых 30 %: ${j.oos.n}, ${j.oos.mean}% (${j.oos.z}); в плюсе ${j.folds} из 4 четвертей и на ${Math.round(j.breadth * 100)}% монет — учебные сделки вперёд`
      : j.passes
        ? 'прошла историю, ждёт места среди учебных'
        : '';
    ins.run(id, cName(g), JSON.stringify(g), toShadow ? 'shadow' : 'tried', j.is.n, j.is.mean, j.is.z, j.oos.n, j.oos.mean, j.oos.z, j.score, toShadow ? nowMs : null, at, at, why);
  }
  ctx.state.set(TRIED_KEY, String(Number(ctx.state.get(TRIED_KEY) ?? '0') + tried));
  // forget the weakest tried ones; the strong stay as parents
  const n = count(db, 'tried');
  if (n > CRYPTO.keepTried) db.prepare("DELETE FROM pulse_crypto_lab WHERE id IN (SELECT id FROM pulse_crypto_lab WHERE status = 'tried' ORDER BY score ASC LIMIT ?)").run(n - CRYPTO.keepTried);
  // a passing one that waited gets a free place
  if (free > 0) {
    const waiting = db.prepare("SELECT id FROM pulse_crypto_lab WHERE status = 'tried' AND why = 'прошла историю, ждёт места среди учебных' ORDER BY score DESC LIMIT ?").all(free) as { id: string }[];
    for (const w of waiting)
      db.prepare("UPDATE pulse_crypto_lab SET status = 'shadow', shadow_at = ?, why = 'прошла историю — учебные сделки вперёд', judged_at = ? WHERE id = ?").run(nowMs, at, w.id);
    shadow += waiting.length;
  }
  return { tried, shadow };
}

/**
 * Learning trades: each candidate's trades on the candles that came after it was fixed (shadow_at), worked out again
 * from the candles each time — the same rules give the same trades, so a restart or a gap loses nothing and invents
 * nothing. Then the ladder: above the luck bar after 30 forward trades → admitted; in the minus, or plainly unable to
 * reach the bar, → dropped.
 */
export function cryptoForward(ctx: AppContext): string[] {
  const db = ctx.db;
  const all = loadSeries(db);
  const out: string[] = [];
  if (!all.length) return out;
  const at = nowIso(ctx.clock);
  const rows = db.prepare("SELECT id, name, genome, status, shadow_at FROM pulse_crypto_lab WHERE status IN ('shadow', 'admitted')").all() as {
    id: string;
    name: string;
    genome: string;
    status: string;
    shadow_at: number;
  }[];

  const bar = luckBar(Math.max(2, rows.length + count(db, 'dropped')));
  const del = db.prepare('DELETE FROM pulse_crypto_trades WHERE strategy = ?');
  const ins = db.prepare('INSERT OR REPLACE INTO pulse_crypto_trades (strategy, pair, side, entry_t, entry, exit_t, exit, ret, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const r of rows) {
    const trades = simulate(JSON.parse(r.genome) as CGenome, all, r.shadow_at);
    db.transaction(() => {
      del.run(r.id);
      for (const x of trades) ins.run(r.id, x.pair, x.side, x.entryT, x.entry, x.exitT, x.exit, x.ret, x.reason);
    })();
    const closed = trades.filter((x) => x.ret !== null);
    const st = { ...pctStats(closed.map((x) => x.ret!)), z: dayZ(closed) };
    db.prepare('UPDATE pulse_crypto_lab SET fwd_n = ?, fwd_mean = ?, fwd_z = ?, fwd_sum = ? WHERE id = ?').run(st.n, st.mean, st.z, st.sum, r.id);
    const z = st.z ?? 0;
    const set = (status: string, why: string, line: string) => {
      db.prepare('UPDATE pulse_crypto_lab SET status = ?, why = ?, judged_at = ? WHERE id = ?').run(status, why, at, r.id);
      out.push(line);
    };
    if (r.status === 'shadow') {
      if (st.n >= CRYPTO.admit.minFwd && (st.mean ?? 0) > 0 && z >= bar) {
        set('admitted', `вперёд: ${st.n} учебных сделок, ${st.mean}% в среднем, ${z} ст. ош. ≥ планки ${bar}`, `крипта: допущена — ${r.name}`);
      } else if (st.n >= CRYPTO.admit.minFwd && (st.mean ?? 0) <= 0) set('dropped', `вперёд в минус: ${st.n} сделок, ${st.mean}% в среднем`, `крипта: отброшена — ${r.name}`);
      else if (st.n >= 15 && z <= -2) set('dropped', `вперёд уверенно в минус: ${st.n} сделок, ${z} ст. ош.`, `крипта: отброшена — ${r.name}`);
      else if (st.n >= 60 && z * Math.sqrt(CRYPTO.giveUpFwd / st.n) < bar - 1)
        set(
          'dropped',
          `не дотянется до планки ${bar}: при том же темпе к ${CRYPTO.giveUpFwd} сделкам было бы ${Math.round(z * Math.sqrt(CRYPTO.giveUpFwd / st.n) * 100) / 100}`,
          `крипта: отброшена — ${r.name}`,
        );
      else if (st.n >= CRYPTO.giveUpFwd) set('dropped', `за ${st.n} учебных сделок не поднялась выше планки удачи`, `крипта: отброшена — ${r.name}`);
    } else if (st.n >= CRYPTO.admit.minFwd && ((st.mean ?? 0) <= 0 || z < 1)) {
      set('shadow', `вперёд перестала держать плюс (${st.mean}%, ${z}) — снята, учится дальше`, `крипта: снята с допуска — ${r.name}`);
    }
  }

  return out;
}

// ── the board ───────────────────────────────────────────────────────────────

/** The correlation of hourly log returns over the last `n` hours for every two pairs (aligned by time). */
export function correlations(all: Series[], n: number): { a: string; b: string; r: number }[] {
  const rets = new Map<string, Map<number, number>>();
  for (const s of all) {
    const m = new Map<number, number>();
    for (let i = Math.max(1, s.t.length - n); i < s.t.length; i++) m.set(s.t[i]!, Math.log(s.c[i]! / s.c[i - 1]!));
    rets.set(s.pair, m);
  }
  const out: { a: string; b: string; r: number }[] = [];
  const pairs = [...rets.keys()];
  for (let x = 0; x < pairs.length; x++)
    for (let y = x + 1; y < pairs.length; y++) {
      const A = rets.get(pairs[x]!)!,
        B = rets.get(pairs[y]!)!;
      let n0 = 0,
        sa = 0,
        sb = 0,
        saa = 0,
        sbb = 0,
        sab = 0;
      for (const [t, a] of A) {
        const b = B.get(t);
        if (b === undefined) continue;
        n0++;
        sa += a;
        sb += b;
        saa += a * a;
        sbb += b * b;
        sab += a * b;
      }
      if (n0 < 48) continue;
      const cov = sab / n0 - (sa / n0) * (sb / n0),
        va = saa / n0 - (sa / n0) ** 2,
        vb = sbb / n0 - (sb / n0) ** 2;
      if (va > 0 && vb > 0) out.push({ a: pairs[x]!, b: pairs[y]!, r: Math.round((cov / Math.sqrt(va * vb)) * 100) / 100 });
    }
  return out;
}

export interface CryptoBoard {
  pairs: {
    pair: string;
    candles: number;
    from: string | null;
    to: string | null;
    last: number | null;
    change24: number | null;
  }[];
  tried: number;
  counts: Record<'tried' | 'shadow' | 'admitted' | 'dropped', number>;
  bar: number;
  strategies: {
    id: string;
    name: string;
    status: string;
    isN: number | null;
    isMean: number | null;
    isZ: number | null;
    oosN: number | null;
    oosMean: number | null;
    oosZ: number | null;
    fwdN: number;
    fwdMean: number | null;
    fwdZ: number | null;
    why: string;
  }[];
  /** who moves together: the correlation of hourly returns over the last 30 days, the pairs above 0.5 */
  links: { a: string; b: string; r: number }[];
  /** funding in force now, % per 8 h */
  funding: Record<string, number | null>;
  trades: {
    strategy: string;
    name: string;
    pair: string;
    side: string;
    entryT: number;
    exitT: number | null;
    ret: number | null;
    reason: string | null;
  }[];
  open: number;
}

export function cryptoBoard(ctx: AppContext): CryptoBoard {
  const db = ctx.db;
  const pairs = PAIRS.map((pair) => {
    const r = db.prepare('SELECT COUNT(*) AS n, MIN(t) AS a, MAX(t) AS b FROM pulse_bars WHERE pair = ?').get(pair) as { n: number; a: number | null; b: number | null };
    const last = r.b === null ? null : (db.prepare('SELECT c FROM pulse_bars WHERE pair = ? AND t = ?').get(pair, r.b) as { c: number }).c;
    const day = r.b === null ? null : ((db.prepare('SELECT c FROM pulse_bars WHERE pair = ? AND t = ?').get(pair, r.b - 24 * CRYPTO.hour) as { c: number } | undefined)?.c ?? null);
    return {
      pair,
      candles: r.n,
      from: r.a === null ? null : new Date(r.a).toISOString().slice(0, 10),
      to: r.b === null ? null : new Date(r.b).toISOString().slice(0, 16).replace('T', ' '),
      last,
      change24: last !== null && day ? Math.round((last / day - 1) * 1000) / 10 : null,
    };
  });
  const counts = {
    tried: count(db, 'tried'),
    shadow: count(db, 'shadow'),
    admitted: count(db, 'admitted'),
    dropped: count(db, 'dropped'),
  };
  const strategies = db
    .prepare(
      "SELECT id, name, status, is_n AS isN, is_mean AS isMean, is_z AS isZ, oos_n AS oosN, oos_mean AS oosMean, oos_z AS oosZ, fwd_n AS fwdN, fwd_mean AS fwdMean, fwd_z AS fwdZ, why FROM pulse_crypto_lab ORDER BY CASE status WHEN 'admitted' THEN 0 WHEN 'shadow' THEN 1 WHEN 'tried' THEN 2 ELSE 3 END, COALESCE(fwd_z, -9) DESC, score DESC LIMIT 60",
    )
    .all() as CryptoBoard['strategies'];
  const trades = db
    .prepare(
      'SELECT t.strategy, l.name, t.pair, t.side, t.entry_t AS entryT, t.exit_t AS exitT, t.ret, t.reason FROM pulse_crypto_trades t JOIN pulse_crypto_lab l ON l.id = t.strategy ORDER BY COALESCE(t.exit_t, t.entry_t) DESC LIMIT 40',
    )
    .all() as CryptoBoard['trades'];
  const open = (db.prepare('SELECT COUNT(*) AS n FROM pulse_crypto_trades WHERE ret IS NULL').get() as { n: number }).n;
  const all = loadSeries(db);
  const links = correlations(all, 720).filter((x) => x.r >= 0.5);
  const funding = Object.fromEntries(
    PAIRS.map((p) => [p, (db.prepare('SELECT rate FROM pulse_funding WHERE pair = ? ORDER BY t DESC LIMIT 1').get(p) as { rate: number } | undefined)?.rate ?? null]),
  );
  return {
    pairs,
    links,
    funding,
    tried: Number(ctx.state.get(TRIED_KEY) ?? '0'),
    counts,
    bar: luckBar(Math.max(2, counts.shadow + counts.admitted + counts.dropped)),
    strategies,
    trades,
    open,
  };
}
