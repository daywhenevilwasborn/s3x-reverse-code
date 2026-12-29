import { DeskError } from '@shared/ipc';
import type { AppContext } from '@main/core/context';
import type { Db } from '@main/db/connection';
import { futOf, PAIRS } from './crypto-config';

/**
 * The depth map: the order book of Binance's spot market (open data, no key) as a landscape. Each minute the book of a
 * few pairs is folded into price steps and kept, so the map can be rewound; while the map is open the shown pair is read
 * every few seconds, with its trades. The map also judges itself: does a book leaning to one side foretell the next
 * quarter of an hour? The answer is counted from its own records, not assumed.
 */

const API = 'https://data-api.binance.vision/api/v3';
const UA = 'S3X-REVERSE/0.1 (desktop app)';
const MIN = 60_000;

export const DEPTH = {
  /** how far from the price the map looks, a share of it */
  range: 0.015,
  /** a step's height as a share of the price, before rounding to a round number */
  step: 0.0003,
  /** the lean and the walls are read this close to the price */
  near: 0.01,
  always: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
  maxPairs: 10,
  keepBinsMs: 48 * 3_600_000,
  keepMs: 30 * 86_400_000,
  /** rows of the landscape sent to the screen */
  rows: 140,
  /** the live book is asked no more often than this */
  liveMs: 4_000,
  /** the check: a lean from this on, the price this much later, at least this many separate cases on each side */
  lean: 0.2,
  aheadMs: 15 * MIN,
  minCases: 100,
} as const;

export interface DepthFrame {
  at: number;
  mid: number;
  step: number;
  lo: number;
  bins: number[];
  lean: number;
}
export interface DepthTrade {
  id: number;
  at: number;
  price: number;
  usd: number;
  /** who came to the other: a buyer lifting the asks, or a seller hitting the bids */
  side: 'buy' | 'sell';
}
export interface DepthWall {
  price: number;
  usd: number;
  side: 'bid' | 'ask';
  /** % from the price */
  away: number;
  /** minutes it has stood there (null: only one record so far) */
  minutes: number | null;
}
export interface DepthPosition {
  id: number;
  side: 'long' | 'short';
  entry: number;
  stop: number | null;
  target: number | null;
}
export interface DepthTile {
  pair: string;
  price: number;
  chg24: number;
  /** $ traded in 24 hours */
  vol24: number;
}
export interface DepthCheck {
  /** separate cases: the book leaned to the buyers / to the sellers */
  bids: { n: number; mean: number };
  asks: { n: number; mean: number };
  need: number;
  /** the difference in standard errors, null while there are too few cases */
  z: number | null;
}
export interface DepthMap {
  pair: string;
  hours: number;
  frames: DepthFrame[];
  walls: DepthWall[];
  positions: DepthPosition[];
  check: DepthCheck;
}
export interface DepthLive {
  frame: DepthFrame;
  trades: DepthTrade[];
}

const knownPair = (pair: string): string => {
  if (!(PAIRS as readonly string[]).includes(pair)) throw new DeskError('NOT_FOUND', 'такой пары в «Пульсе» нет');
  return pair;
};

/** 1, 2 or 5 times a power of ten, the nearest from below. */
export function roundStep(x: number): number {
  const p = 10 ** Math.floor(Math.log10(x));
  const m = x / p;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
}

type Level = [price: number, qty: number];
const levels = (v: unknown): Level[] =>
  Array.isArray(v) ? (v as unknown[][]).map((r): Level => [Number(r[0]), Number(r[1])]).filter(([p, q]) => p > 0 && q > 0 && Number.isFinite(p * q)) : [];

/** A raw book folded into steps on a fixed grid (multiples of the step), $ in each. */
export function foldBook(raw: unknown, at: number): (DepthFrame & { reach: number }) | null {
  const j = raw as { bids?: unknown; asks?: unknown } | null;
  const bids = levels(j?.bids),
    asks = levels(j?.asks);
  if (!bids.length || !asks.length) return null;
  const mid = (bids[0]![0] + asks[0]![0]) / 2;
  const step = roundStep(mid * DEPTH.step);
  const first = Math.floor((mid * (1 - DEPTH.range)) / step);
  const n = Math.ceil((mid * (1 + DEPTH.range)) / step) - first;
  const bins = new Array<number>(n).fill(0);
  let b = 0,
    a = 0;
  const put = (list: Level[], bid: boolean): void => {
    for (const [p, q] of list) {
      const i = Math.floor(p / step + 1e-9) - first;
      if (i >= 0 && i < n) bins[i]! += p * q;
      if (Math.abs(p / mid - 1) <= DEPTH.near) {
        if (bid) b += p * q;
        else a += p * q;
      }
    }
  };
  put(bids, true);
  put(asks, false);
  return {
    at,
    mid,
    step,
    lo: first * step,
    bins: bins.map(Math.round),
    lean: a + b > 0 ? Math.round(((b - a) / (a + b)) * 1000) / 1000 : 0,
    // how far the exchange's answer goes on its shorter side
    reach: Math.min(1 - bids[bids.length - 1]![0] / mid, asks[asks.length - 1]![0] / mid - 1),
  };
}

/** pairs whose thousand levels end too close to the price (BTC, ETH): asked for five thousand */
const deep = new Set<string>();

async function readBook(ctx: AppContext, pair: string): Promise<DepthFrame> {
  const ask = async (limit: number) => {
    const res = await ctx.http(`${API}/depth?symbol=${pair}&limit=${limit}`, { headers: { accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new DeskError('UNAVAILABLE', `Binance: HTTP ${res.status}`);
    const f = foldBook(await res.json(), ctx.clock.now().getTime());
    if (!f) throw new DeskError('UNAVAILABLE', 'Binance: пустой стакан');
    return f;
  };
  let f = await ask(deep.has(pair) ? 5000 : 1000);
  if (f.reach < DEPTH.near && !deep.has(pair)) {
    deep.add(pair);
    f = await ask(5000);
  }
  const { reach: _, ...frame } = f;
  return frame;
}

/** What the collector keeps: the big three, the pairs with an open demo trade, the pair last looked at. */
export function watchedPairs(ctx: AppContext): string[] {
  const open = (ctx.db.prepare("SELECT DISTINCT pair FROM pulse_crypto_paper WHERE status = 'open'").all() as { pair: string }[]).map((r) => r.pair);
  const seen = ctx.state.get('pulse.depth.pair');
  return [...new Set([...DEPTH.always, ...(seen ? [seen] : []), ...open])].filter((p) => (PAIRS as readonly string[]).includes(p)).slice(0, DEPTH.maxPairs);
}

/** The minute's records. One pair that fails does not stop the others. */
export async function collectDepth(ctx: AppContext): Promise<number> {
  const ins = ctx.db.prepare('INSERT OR REPLACE INTO pulse_depth (pair, at, mid, step, lo, bins, lean) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const pairs = watchedPairs(ctx);
  const failed: string[] = [];
  for (const pair of pairs) {
    try {
      const f = await readBook(ctx, pair);
      ins.run(pair, f.at, f.mid, f.step, f.lo, JSON.stringify(f.bins), f.lean);
    } catch (e) {
      failed.push(`${pair}: ${(e as Error).message}`);
    }
  }
  const now = ctx.clock.now().getTime();
  ctx.db.prepare('UPDATE pulse_depth SET bins = NULL WHERE bins IS NOT NULL AND at < ?').run(now - DEPTH.keepBinsMs);
  ctx.db.prepare('DELETE FROM pulse_depth WHERE at < ?').run(now - DEPTH.keepMs);
  if (failed.length === pairs.length) throw new Error(failed[0]);
  return pairs.length - failed.length;
}

/** $ standing at a price in a frame, one step of slack to each side (a wall that moved a tick is the same wall). */
function standing(f: DepthFrame, price: number): number {
  const i = Math.floor((price - f.lo) / f.step + 1e-6);
  return Math.max(f.bins[i - 1] ?? 0, f.bins[i] ?? 0, f.bins[i + 1] ?? 0);
}

/** The biggest heaps near the price: three each side, at least four times the usual step, with how long they have stood. */
export function wallsOf(frames: readonly DepthFrame[]): DepthWall[] {
  const f = frames[frames.length - 1];
  if (!f) return [];
  const out: DepthWall[] = [];
  for (const side of ['ask', 'bid'] as const) {
    const near = f.bins
      .map((usd, i) => ({ usd, price: f.lo + (i + 0.5) * f.step }))
      .filter((b) => (side === 'bid' ? b.price < f.mid : b.price > f.mid) && Math.abs(b.price / f.mid - 1) <= DEPTH.near);
    const usual = near.map((b) => b.usd).sort((x, y) => x - y)[Math.floor(near.length / 2)] ?? 0;
    for (const b of near
      .filter((x) => x.usd > 0 && x.usd >= usual * 4)
      .sort((x, y) => y.usd - x.usd)
      .slice(0, 3)) {
      let since = f.at;
      for (let k = frames.length - 2; k >= 0; k -= 1) {
        if (standing(frames[k]!, b.price) < b.usd / 2) break;
        since = frames[k]!.at;
      }
      out.push({ price: b.price, usd: b.usd, side, away: (b.price / f.mid - 1) * 100, minutes: frames.length < 2 ? null : Math.round((f.at - since) / MIN) });
    }
  }
  return out.sort((x, y) => y.price - x.price);
}

/** Does the lean foretell the next quarter of an hour? Cases of one pair never overlap: each waits for the last to end. */
export function depthCheck(rows: readonly { pair: string; at: number; mid: number; lean: number }[]): DepthCheck {
  const by = new Map<string, { at: number; mid: number; lean: number }[]>();
  for (const r of rows) {
    const list = by.get(r.pair);
    if (list) list.push(r);
    else by.set(r.pair, [r]);
  }
  const up: number[] = [],
    down: number[] = [];
  for (const list of by.values()) {
    let free = 0,
      j = 0;
    for (const r of list) {
      if (r.at < free || Math.abs(r.lean) < DEPTH.lean) continue;
      while (j < list.length && list[j]!.at < r.at + DEPTH.aheadMs) j += 1;
      const then = list[j];
      if (!then) break;
      // REVERSE was off in between: that is not a quarter of an hour
      if (then.at > r.at + DEPTH.aheadMs * 1.5) continue;
      (r.lean > 0 ? up : down).push((then.mid / r.mid - 1) * 100);
      free = then.at;
    }
  }
  const stat = (v: number[]) => {
    const mean = v.length ? v.reduce((a, x) => a + x, 0) / v.length : 0;
    return { n: v.length, mean, se2: v.length > 1 ? v.reduce((a, x) => a + (x - mean) ** 2, 0) / (v.length - 1) / v.length : 0 };
  };
  const b = stat(up),
    a = stat(down);
  const se = Math.sqrt(b.se2 + a.se2);
  return {
    bids: { n: b.n, mean: b.mean },
    asks: { n: a.n, mean: a.mean },
    need: DEPTH.minCases,
    z: Math.min(a.n, b.n) >= DEPTH.minCases && se > 0 ? (b.mean - a.mean) / se : null,
  };
}

/** the check walks a month: every fifth minute is enough for cases a quarter of an hour long, and once an hour */
const checks = new WeakMap<Db, { at: number; value: DepthCheck }>();
function checkOf(db: Db, now: number): DepthCheck {
  const had = checks.get(db);
  if (had && now - had.at < 60 * MIN) return had.value;
  const value = depthCheck(db.prepare('SELECT pair, at, mid, lean FROM pulse_depth WHERE (at / 60000) % 5 = 0 ORDER BY pair, at').all() as { pair: string; at: number; mid: number; lean: number }[]);
  checks.set(db, { at: now, value });
  return value;
}

/** How many of the spot market's coins one contract of the perpetual's price stands for (1000PEPE and its kin). */
export const futScale = (pair: string): number => (futOf(pair) === pair ? 1 : 1000);

export function depthMap(ctx: AppContext, pair: string, hours: number): DepthMap {
  knownPair(pair);
  ctx.state.set('pulse.depth.pair', pair);
  const now = ctx.clock.now().getTime();
  const all = ctx.db.prepare('SELECT at FROM pulse_depth WHERE pair = ? AND at >= ? AND bins IS NOT NULL ORDER BY at').all(pair, now - hours * 3_600_000) as { at: number }[];
  const every = Math.max(1, Math.ceil(all.length / DEPTH.rows));
  // counted from the end: the newest record is always there
  const want = all.filter((_, i) => (all.length - 1 - i) % every === 0).map((r) => r.at);
  const get = ctx.db.prepare('SELECT at, mid, step, lo, bins, lean FROM pulse_depth WHERE pair = ? AND at = ?');
  const read = (at: number): DepthFrame => {
    const r = get.get(pair, at) as Omit<DepthFrame, 'bins'> & { bins: string };
    return { ...r, bins: JSON.parse(r.bins) as number[] };
  };
  const scale = futScale(pair);
  const positions = (
    ctx.db.prepare("SELECT id, side, entry, stop0, target FROM pulse_crypto_paper WHERE status = 'open' AND pair = ?").all(pair) as { id: number; side: 'long' | 'short'; entry: number; stop0: number; target: number | null }[]
  ).map((p) => ({ id: p.id, side: p.side, entry: p.entry / scale, stop: p.stop0 / scale, target: p.target === null ? null : p.target / scale }));
  const frames = want.map(read);
  return { pair, hours, frames, walls: wallsOf(frames), positions, check: checkOf(ctx.db, now) };
}

interface Live {
  at: number;
  value: DepthLive;
  lastId: number;
}
const lives = new WeakMap<Db, Map<string, Live>>();
const asking = new WeakMap<Db, Map<string, Promise<DepthLive>>>();

/** The shown pair now: its book and the trades since the last look. */
export async function depthLive(ctx: AppContext, pair: string): Promise<DepthLive> {
  knownPair(pair);
  const mine = lives.get(ctx.db) ?? new Map<string, Live>();
  lives.set(ctx.db, mine);
  const running = asking.get(ctx.db) ?? new Map<string, Promise<DepthLive>>();
  asking.set(ctx.db, running);
  const now = ctx.clock.now().getTime();
  const had = mine.get(pair);
  if (had && now - had.at < DEPTH.liveMs) return had.value;
  const busy = running.get(pair);
  if (busy) return busy;
  const job = (async () => {
    const [frame, trades] = await Promise.all([readBook(ctx, pair), readTrades(ctx, pair, had && now - had.at < MIN ? had.lastId : null)]);
    const value = { frame, trades };
    mine.set(pair, { at: now, value, lastId: trades[trades.length - 1]?.id ?? had?.lastId ?? 0 });
    return value;
  })().finally(() => running.delete(pair));
  running.set(pair, job);
  return job;
}

async function readTrades(ctx: AppContext, pair: string, after: number | null): Promise<DepthTrade[]> {
  const res = await ctx.http(`${API}/aggTrades?symbol=${pair}&limit=1000${after ? `&fromId=${after + 1}` : ''}`, {
    headers: { accept: 'application/json', 'user-agent': UA },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new DeskError('UNAVAILABLE', `Binance: HTTP ${res.status}`);
  const j = (await res.json()) as { a: number; p: string; q: string; T: number; m: boolean }[];
  if (!Array.isArray(j)) return [];
  return j.map((x) => ({ id: x.a, at: x.T, price: Number(x.p), usd: Number(x.p) * Number(x.q), side: x.m ? ('sell' as const) : ('buy' as const) })).filter((x) => Number.isFinite(x.usd));
}

/** The market at a glance: every pair of the crypto lab, its day and its weight in money. */
export function depthTiles(db: Db): DepthTile[] {
  const q = db.prepare('SELECT t, o, c, v FROM pulse_bars WHERE pair = ? ORDER BY t DESC LIMIT 24');
  return PAIRS.flatMap((pair) => {
    const rows = q.all(pair) as { t: number; o: number; c: number; v: number }[];
    if (rows.length < 24) return [];
    return [{ pair, price: rows[0]!.c, chg24: (rows[0]!.c / rows[23]!.o - 1) * 100, vol24: rows.reduce((a, r) => a + r.v, 0) }];
  }).sort((a, b) => b.vol24 - a.vol24);
}

// ── one demo trade on its candles ───────────────────────────────────────────

export interface TradeReplay {
  id: number;
  pair: string;
  name: string;
  side: 'long' | 'short';
  entry: number;
  openedAt: number;
  stop: number;
  target: number | null;
  exit: number | null;
  closedAt: number | null;
  reason: string | null;
  pnlUsd: number | null;
  pnlPct: number | null;
  /** hourly candles from two days before the entry to a day after the exit */
  bars: { t: number; o: number; h: number; l: number; c: number }[];
  /** the furthest the price went for the trade and against it while it was open, % */
  best: number | null;
  worst: number | null;
}

export function tradeReplay(db: Db, id: number): TradeReplay {
  const p = db.prepare('SELECT * FROM pulse_crypto_paper WHERE id = ?').get(id) as
    | {
        id: number; pair: string; name: string; side: 'long' | 'short'; entry: number; opened_at: number; stop0: number; target: number | null;
        exit: number | null; closed_at: number | null; reason: string | null; pnl_usd: number | null; pnl_pct: number | null;
      }
    | undefined;
  if (!p) throw new DeskError('NOT_FOUND', 'сделка не найдена');
  const k = futScale(p.pair);
  const H = 3_600_000;
  const bars = (
    db.prepare('SELECT t, o, h, l, c FROM pulse_bars WHERE pair = ? AND t >= ? AND t <= ? ORDER BY t').all(p.pair, p.opened_at - 48 * H, (p.closed_at ?? Number.MAX_SAFE_INTEGER - 24 * H) + 24 * H) as TradeReplay['bars']
  ).map((b) => ({ t: b.t, o: b.o * k, h: b.h * k, l: b.l * k, c: b.c * k }));
  // whole hours inside the trade only: the hour of the entry began before it
  const inside = bars.filter((b) => b.t >= p.opened_at && b.t + H <= (p.closed_at ?? Infinity));
  const dir = p.side === 'long' ? 1 : -1;
  const move = (price: number): number => (price / p.entry - 1) * 100 * dir;
  const hi = Math.max(...inside.map((b) => b.h)),
    lo = Math.min(...inside.map((b) => b.l));
  return {
    id: p.id, pair: p.pair, name: p.name, side: p.side, entry: p.entry, openedAt: p.opened_at, stop: p.stop0, target: p.target,
    exit: p.exit, closedAt: p.closed_at, reason: p.reason, pnlUsd: p.pnl_usd, pnlPct: p.pnl_pct, bars,
    best: inside.length ? move(dir > 0 ? hi : lo) : null,
    worst: inside.length ? move(dir > 0 ? lo : hi) : null,
  };
}
