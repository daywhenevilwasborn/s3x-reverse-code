import { noteCompute } from '@main/native/core';
import { simulateCore } from './crypto-core';
import { pctStats } from './lab';
import { SESSIONS, inSession } from './regime';
import { CRYPTO } from './crypto-config';
import { type Series } from './crypto-data';
import { type CGenome, cGenomeId } from './crypto-genome';

// A crypto strategy played over the candles: the indicators, the entry and exit rules, the trades, and the judgement
// on the older and the newer part of the history.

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
 * The z of daily results: 24 coins move with BTC, so the trades of one day are not 24 separate pieces of
 * evidence. The trades are summed by the day they opened and the z is of those days — an honest measure, not inflated.
 */
export function dayZ(trades: { entryT: number; ret: number | null }[], span = 1): number | null {
  // `span` days are one piece of evidence: trades held for four days that opened a day apart lived through the same move
  const len = Math.max(1, span) * 86_400_000;
  const days = new Map<number, number>();
  for (const x of trades) if (x.ret !== null) days.set(Math.floor(x.entryT / len), (days.get(Math.floor(x.entryT / len)) ?? 0) + x.ret);
  if (days.size < 5) return null;
  return pctStats([...days.values()]).z;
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
  if (g.fam === 'any') {
    // the market's twin: no signal, every hour it is flat
  } else if (g.fam === 'trend') {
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

/**
 * Every trade of the genome on these pairs from `from` on (one at a time per pair); an open one has no exit yet.
 * Played on the Rust core when it is there (crypto-core.ts, ×N on two years of 24 pairs), else here: the same trades.
 */
export function simulate(g: CGenome, all: Series[], from = 0): CTrade[] {
  const fast = simulateCore(g, all, from);
  noteCompute('крипто-лаборатория', fast !== null);
  return fast ?? simulateTs(g, all, from);
}

/** The TypeScript twin of the core's simulator: the reference the core is checked against. */
export function simulateTs(g: CGenome, all: Series[], from = 0): CTrade[] {
  const btcUp = btcUpOf(g, all);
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

/**
 * The trades with the ones still open counted at the last close, as if closed there. Closed trades alone flatter a
 * strategy with a near target and a far stop: its winners close in hours, its losers hang open and are not counted
 * (24.12: +1.71 % a trade by the closed ones, +0.48 % with the twenty open ones).
 */
export function marked(trades: CTrade[], all: Series[]): { entryT: number; ret: number }[] {
  const last = new Map(all.filter((s) => s.c.length).map((s) => [s.pair, s.c[s.c.length - 1]!]));
  const out: { entryT: number; ret: number }[] = [];
  for (const x of trades) {
    const now = x.ret === null ? last.get(x.pair) : undefined;
    if (x.ret === null && now === undefined) continue;
    const raw = now === undefined ? 0 : x.side === 'long' ? (now / x.entry - 1) * 100 : (1 - now / x.entry) * 100;
    out.push({ entryT: x.entryT, ret: x.ret ?? Math.round((raw - CRYPTO.costPct) * 100) / 100 });
  }
  return out;
}

/** BTC above (1) or below (−1) its 200-hour average at an hour; null when the genome does not ask */
function btcUpOf(g: CGenome, all: Series[]): ((t: number) => number) | null {
  const btc = all.find((s) => s.pair === 'BTCUSDT');
  if (!btc || !g.btc) return null;
  const e = memo(btc, 'e200', () => ema(btc.c, 200));
  const idx = new Map<number, number>();
  btc.t.forEach((t, i) => idx.set(t, i));
  return (t) => {
    const i = idx.get(t);
    return i === undefined || i < 200 ? 0 : btc.c[i]! > e[i]! ? 1 : -1;
  };
}

/**
 * The entries a genome gives now: the pairs whose last closed hour fires it. The trade opens in the hour that follows
 * (the simulator fills at its open; the demo account at the price of the moment it sees the signal). `atr` is the ATR of
 * the signal hour, the stop's unit when the genome counts it in ATRs.
 */
export function signalsNow(g: CGenome, all: Series[]): { pair: string; hourT: number; atr: number }[] {
  const btcUp = btcUpOf(g, all);
  const out: { pair: string; hourT: number; atr: number }[] = [];
  for (const s of all) {
    const i = s.t.length - 1;
    if (i < 201 || !entryAt(g, s, i, btcUp)) continue;
    out.push({ pair: s.pair, hourT: s.t[i]! + CRYPTO.hour, atr: g.atr ? memo(s, 'atr14', () => atrOf(s))[i]! : 0 });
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
  /** its market twin's mean on the newer 30 %: the strategy must earn more there */
  oosTwin: number | null;
  score: number;
  passes: boolean;
}

/**
 * The market's twin of a strategy: the same side and the same exits, entering at any hour it is flat, with no filter.
 * 23.12: every admitted strategy was a short, and their forward plus came from the fall of BTC from 60k to 47k
 * (30.11–11.12) — any short made money then. A strategy's edge is what it earns over its twin in the same hours.
 */
export const marketTwin = (g: CGenome): CGenome => ({ ...g, fam: 'any', a: 0, b: 0, btc: 0, vol: 0, session: -1, fund: undefined });

const twins = new WeakMap<Series[], Map<string, number | null>>();

/**
 * Mean % per trade of the twin from `from` on (the open ones at the last close), the yardstick; null without trades. Many strategies share one
 * twin (the same side and exits), so it is worked out once per history and window.
 */
export function twinMean(g: CGenome, all: Series[], from = 0): number | null {
  const tw = marketTwin(g);
  const key = `${cGenomeId(tw)}@${from}`;
  const cache = twins.get(all) ?? twins.set(all, new Map()).get(all)!;
  if (cache.has(key)) return cache.get(key)!;
  const xs = marked(simulate(tw, all, from), all);
  const v = xs.length ? Math.round((xs.reduce((a, x) => a + x.ret, 0) / xs.length) * 100) / 100 : null;
  cache.set(key, v);
  return v;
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
  // sharper: one good stretch of the market is not an edge — it must earn in at least 3 of the 4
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
  const passesAlone =
    is.n >= sh.minIs && oos.n >= sh.minOos && (is.mean ?? 0) > 0 && (oos.mean ?? 0) > 0 && (is.z ?? 0) >= sh.minIsZ && (oos.z ?? 0) >= sh.minOosZ && folds >= sh.minFolds && breadth >= sh.minBreadth;
  // only what passed alone is held against its twin (the twin costs a simulation)
  const oosTwin = passesAlone ? twinMean(g, all, split) : null;
  const passes = passesAlone && (oos.mean ?? 0) > (oosTwin ?? 0);
  // a handful of trades proves nothing: their z is noise (3 equal returns give a z in the millions), so they score low
  const zOf = (st: typeof is, min: number) => (st.n >= min ? Math.max(-5, Math.min(st.z ?? -5, 6)) : -5);
  const score = Math.round((zOf(oos, 10) + 0.5 * Math.min(zOf(is, 20), 4)) * 100) / 100;
  return {
    is,
    oos,
    folds,
    breadth: Math.round(breadth * 100) / 100,
    oosTwin,
    score: Math.round((score + 0.25 * folds + breadth) * 100) / 100,
    passes,
  };
}
