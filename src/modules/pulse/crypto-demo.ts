// The crypto demo account (23.12): the admitted crypto strategies trade USDT-margined perpetuals on paper, long and
// short, at the exchange's own prices of the moment. The learning trades fill at the open of the hour and pay a flat
// 0.3 %; here a position opens at the price when REVERSE sees the signal, its stop, target and trailing stop are
// watched on minute candles, and it pays the taker fee and a slippage both ways and the funding every 8 hours. This is
// the account the owner judges Pulse by. Nothing here holds keys or sends an order: only open market data is read.

import type { AppContext } from '@main/core/context';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { CRYPTO, futOf } from './crypto-config';
import { parseKlines, warmSeries, type Candle } from './crypto-data';
import type { CGenome } from './crypto-genome';
import { signalsNow } from './crypto-sim';

export const CDEMO = {
  startUsd: 1_000,
  /** of the account's realized equity per position, at 1× (no leverage) */
  share: 0.1,
  maxOpen: 10,
  /** so many positions one way at full size; the next on that side take half, because the coins move together (02.01) */
  oneWayFull: 3,
  /** Binance USDT-M taker fee, % of the notional each way */
  feePct: 0.05,
  /** the fill's distance from the price of the moment, % each way */
  slipPct: 0.05,
  /** a signal older than this from the start of its hour is let go: the price has moved on */
  freshMin: 40,
  /** after this many closed demo trades an admitted strategy in the minus here is dropped (crypto.ts) */
  dropAfter: 15,
  /** a position below this size is not opened */
  minUsd: 10,
};

const FAPI = 'https://fapi.binance.com/fapi/v1';
const UA = 'S3X-REVERSE/0.1 (desktop app)';
const MIN = 60_000;

interface PosRow {
  id: number;
  strategy: string;
  name: string;
  pair: string;
  side: 'long' | 'short';
  hour_t: number;
  opened_at: number;
  entry: number;
  ref: number;
  qty: number;
  size_usd: number;
  stop0: number;
  target: number | null;
  trail: number;
  peak: number;
  hold_until: number;
  marked_at: number;
  last: number;
  funded_to: number;
  funding_usd: number;
  fee_usd: number;
  status: 'open' | 'closed';
  closed_at: number | null;
  exit: number | null;
  reason: string | null;
  pnl_usd: number | null;
  pnl_pct: number | null;
}

/** The levels a position is opened with, from the genome and the price of the moment (`atr` in that price's units). */
export function levelsOf(g: CGenome, price: number, atr: number): { stop0: number; target: number | null } {
  const long = g.side === 'long';
  const atrD = g.atr ? g.atr * atr : 0;
  const stop0 = atrD ? (long ? price - atrD : price + atrD) : long ? price * (1 - g.sl / 100) : price * (1 + g.sl / 100);
  const target = g.tp ? (atrD ? (long ? price + 2 * atrD : price - 2 * atrD) : long ? price * (1 + g.tp / 100) : price * (1 - g.tp / 100)) : null;
  return { stop0, target };
}

/**
 * A position over the minute candles after its last mark (crypto-sim.ts exitFrom, on minutes): the time first, then
 * the stop (within one minute the worse comes first), then the target; the trailing stop follows the best price seen
 * before the minute. `exit.level` is the price the order triggers at, before the slippage.
 */
export function walkPosition(
  p: Pick<PosRow, 'side' | 'stop0' | 'target' | 'trail' | 'peak' | 'hold_until'>,
  minutes: Candle[],
): { peak: number; last: number | null; markedTo: number | null; exit: { t: number; level: number; reason: string } | null } {
  const long = p.side === 'long';
  let peak = p.peak;
  let last: number | null = null;
  let markedTo: number | null = null;
  for (const m of minutes) {
    if (m.t >= p.hold_until) return { peak, last, markedTo, exit: { t: m.t, level: m.o, reason: 'время' } };
    const trail = p.trail ? (long ? peak * (1 - p.trail / 100) : peak * (1 + p.trail / 100)) : null;
    const stop = trail === null ? p.stop0 : long ? Math.max(p.stop0, trail) : Math.min(p.stop0, trail);
    if (long ? m.l <= stop : m.h >= stop) {
      return { peak, last, markedTo, exit: { t: m.t + MIN, level: long ? Math.min(stop, m.o) : Math.max(stop, m.o), reason: trail !== null && stop === trail ? 'трейл' : 'стоп' } };
    }
    if (p.target !== null && (long ? m.h >= p.target : m.l <= p.target)) {
      return { peak, last, markedTo, exit: { t: m.t + MIN, level: long ? Math.max(p.target, m.o) : Math.min(p.target, m.o), reason: 'цель' } };
    }
    peak = long ? Math.max(peak, m.h) : Math.min(peak, m.l);
    last = m.c;
    markedTo = m.t + MIN;
  }
  return { peak, last, markedTo, exit: null };
}

/** The result of a position closed at `fill` (the slippage taken), with the fees both ways and the funding it had. */
export function closeResult(p: Pick<PosRow, 'side' | 'entry' | 'qty' | 'size_usd' | 'funding_usd'>, fill: number): { pnlUsd: number; pnlPct: number; feeUsd: number } {
  const gross = p.side === 'long' ? p.qty * (fill - p.entry) : p.qty * (p.entry - fill);
  const feeUsd = p.size_usd * (CDEMO.feePct / 100) + p.qty * fill * (CDEMO.feePct / 100);
  const pnlUsd = gross - feeUsd + p.funding_usd;
  return { pnlUsd, pnlPct: (pnlUsd / p.size_usd) * 100, feeUsd };
}

const slipped = (side: 'long' | 'short', price: number, opening: boolean): number => {
  // buying fills higher, selling lower: a long buys to open, a short buys to close
  const buy = (side === 'long') === opening;
  return price * (1 + ((buy ? 1 : -1) * CDEMO.slipPct) / 100);
};

const realizedOf = (db: Db): number =>
  CDEMO.startUsd + (db.prepare("SELECT COALESCE(SUM(pnl_usd), 0) AS s FROM pulse_crypto_paper WHERE status = 'closed'").get() as { s: number }).s;

/** Funding settled for a position since its last count, up to `upTo`: a long pays a positive rate, a short receives it. */
function fundingSince(db: Db, p: Pick<PosRow, 'pair' | 'side' | 'qty' | 'entry' | 'funded_to'>, upTo: number): { usd: number; to: number } {
  const rows = db.prepare('SELECT t, rate FROM pulse_funding WHERE pair = ? AND t > ? AND t <= ? ORDER BY t').all(p.pair, p.funded_to, upTo) as { t: number; rate: number }[];
  if (!rows.length) return { usd: 0, to: p.funded_to };
  const sign = p.side === 'long' ? -1 : 1;
  const usd = rows.reduce((a, r) => a + sign * p.qty * p.entry * (r.rate / 100), 0);
  return { usd, to: rows[rows.length - 1]!.t };
}

/**
 * One step of the account: the open positions marked on the minutes since their last mark (and closed when a level
 * was hit), the funding counted, then the new signals of the admitted strategies opened at the price of the moment.
 */
export async function cryptoDemoStep(ctx: AppContext): Promise<{ opened: string[]; closed: string[] }> {
  const db = ctx.db;
  const out = { opened: [] as string[], closed: [] as string[] };
  if (!hasTable(db, 'pulse_crypto_paper')) return out;
  const now = ctx.clock.now().getTime();
  const get = async (url: string): Promise<unknown> => {
    const res = await ctx.http(url, { headers: { accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  const failed: string[] = [];

  // 1. the open positions
  const open = db.prepare("SELECT * FROM pulse_crypto_paper WHERE status = 'open' ORDER BY opened_at").all() as PosRow[];
  const mark = db.prepare('UPDATE pulse_crypto_paper SET peak = ?, last = ?, marked_at = ? WHERE id = ?');
  const shut = db.prepare("UPDATE pulse_crypto_paper SET status = 'closed', closed_at = ?, exit = ?, reason = ?, peak = ?, fee_usd = ?, funding_usd = ?, funded_to = ?, pnl_usd = ?, pnl_pct = ? WHERE id = ?");
  for (const p of open) {
    try {
      const minutes = parseKlines(await get(`${FAPI}/klines?symbol=${futOf(p.pair)}&interval=1m&startTime=${p.marked_at}&limit=1000`), now).filter((m) => m.t >= p.marked_at);
      const w = walkPosition(p, minutes);
      if (w.exit) {
        const f = fundingSince(db, p, w.exit.t);
        const q = { ...p, funding_usd: p.funding_usd + f.usd };
        const fill = slipped(p.side, w.exit.level, false);
        const r = closeResult(q, fill);
        shut.run(w.exit.t, fill, w.exit.reason, w.peak, r.feeUsd, q.funding_usd, f.to, r.pnlUsd, r.pnlPct, p.id);
        out.closed.push(`${p.side === 'long' ? 'лонг' : 'шорт'} ${p.pair.replace('USDT', '')} закрыт: ${w.exit.reason}, ${r.pnlUsd >= 0 ? '+' : '−'}$${Math.abs(r.pnlUsd).toFixed(2)} (${r.pnlPct >= 0 ? '+' : ''}${r.pnlPct.toFixed(2)}%) — ${p.name}`);
      } else if (w.markedTo !== null) mark.run(w.peak, w.last, w.markedTo, p.id);
    } catch (e) {
      failed.push(`${p.pair}: ${(e as Error).message}`);
    }
  }

  // 2. the funding of the open ones, and of the ones closed lately whose last settlement came in after they closed
  const fund = db.prepare('UPDATE pulse_crypto_paper SET funding_usd = funding_usd + ?, funded_to = ?, pnl_usd = CASE WHEN pnl_usd IS NULL THEN NULL ELSE pnl_usd + ? END, pnl_pct = CASE WHEN pnl_usd IS NULL THEN NULL ELSE (pnl_usd + ?) / size_usd * 100 END WHERE id = ?');
  const due = db.prepare("SELECT * FROM pulse_crypto_paper WHERE status = 'open' OR (closed_at > ? AND funded_to < closed_at)").all(now - 3 * CRYPTO.hour) as PosRow[];
  for (const p of due) {
    const f = fundingSince(db, p, p.closed_at ?? now);
    if (f.to > p.funded_to) fund.run(f.usd, f.to, f.usd, f.usd, p.id);
  }

  // 3. the new signals of the admitted strategies, the best edge over the market first
  const admitted = db
    .prepare("SELECT id, name, genome FROM pulse_crypto_lab WHERE status = 'admitted' ORDER BY COALESCE(fwd_mean, 0) - COALESCE(fwd_twin, 0) DESC")
    .all() as { id: string; name: string; genome: string }[];
  if (admitted.length) {
    const all = (await warmSeries(db)).filter((s) => s.t.length && now - (s.t[s.t.length - 1]! + CRYPTO.hour) < CDEMO.freshMin * MIN);
    const held = new Set((db.prepare("SELECT pair FROM pulse_crypto_paper WHERE status = 'open'").all() as { pair: string }[]).map((r) => r.pair));
    const seen = db.prepare('SELECT 1 FROM pulse_crypto_paper WHERE strategy = ? AND pair = ? AND hour_t = ?');
    const put = db.prepare(
      'INSERT INTO pulse_crypto_paper (strategy, name, pair, side, hour_t, opened_at, entry, ref, qty, size_usd, stop0, target, trail, peak, hold_until, marked_at, last, funded_to, fee_usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const realized = realizedOf(db);
    const sides = db.prepare("SELECT COALESCE(SUM(CASE side WHEN 'long' THEN 1 ELSE -1 END), 0) AS net FROM pulse_crypto_paper WHERE status = 'open'").get() as { net: number };
    let net = sides.net;
    let used = (db.prepare("SELECT COALESCE(SUM(size_usd), 0) AS s FROM pulse_crypto_paper WHERE status = 'open'").get() as { s: number }).s;
    for (const a of admitted) {
      if (held.size >= CDEMO.maxOpen) break;
      const g = JSON.parse(a.genome) as CGenome;
      for (const sig of signalsNow(g, all)) {
        if (held.size >= CDEMO.maxOpen) break;
        if (held.has(sig.pair) || now - sig.hourT > CDEMO.freshMin * MIN || seen.get(a.id, sig.pair, sig.hourT)) continue;
        const way = g.side === 'long' ? 1 : -1;
        const size = Math.min(realized * CDEMO.share * (net * way >= CDEMO.oneWayFull ? 0.5 : 1), realized - used);
        if (size < CDEMO.minUsd) break;
        try {
          const j = (await get(`${FAPI}/ticker/price?symbol=${futOf(sig.pair)}`)) as { price?: string };
          const price = Number(j.price);
          if (!(price > 0)) throw new Error('no price');
          // the ATR came from the spot candles: the perpetual may count 1000 coins, so scale it by the two prices
          const s = all.find((x) => x.pair === sig.pair)!;
          const atr = sig.atr * (price / s.c[s.c.length - 1]!);
          const { stop0, target } = levelsOf(g, price, atr);
          const entry = slipped(g.side, price, true);
          const qty = size / entry;
          put.run(a.id, a.name, sig.pair, g.side, sig.hourT, now, entry, price, qty, size, stop0, target, g.trail, price, sig.hourT + g.hold * CRYPTO.hour, now, price, now, size * (CDEMO.feePct / 100));
          held.add(sig.pair);
          used += size;
          net += way;
          out.opened.push(`${g.side === 'long' ? 'лонг' : 'шорт'} ${sig.pair.replace('USDT', '')} на $${size.toFixed(0)} по ${price} — ${a.name}`);
        } catch (e) {
          failed.push(`${sig.pair}: ${(e as Error).message}`);
        }
      }
    }
  }
  noteEquity(db, now);
  if (failed.length) ctx.log.warn(`pulse: крипто-демо — ${failed.slice(0, 4).join('; ')}`);
  return out;
}

/** The account's value of this step, kept by the hour: the latest one and the lowest. */
function noteEquity(db: Db, now: number): void {
  if (!hasTable(db, 'pulse_crypto_equity')) return;
  const b = cryptoDemoBoard(db);
  if (!b.open.length && !b.closedN) return;
  db.prepare('INSERT INTO pulse_crypto_equity (hour, equity, low) VALUES (?, ?, ?) ON CONFLICT(hour) DO UPDATE SET equity = excluded.equity, low = MIN(low, excluded.low)').run(
    Math.floor(now / CRYPTO.hour) * CRYPTO.hour,
    b.equityUsd,
    b.equityUsd,
  );
}

/** Each strategy's closed demo trades: how many and the dollars they made (crypto.ts drops the admitted in the minus). */
export function cryptoDemoByStrategy(db: Db): Map<string, { n: number; sumUsd: number }> {
  if (!hasTable(db, 'pulse_crypto_paper')) return new Map();
  const rows = db.prepare("SELECT strategy, COUNT(*) AS n, COALESCE(SUM(pnl_usd), 0) AS s FROM pulse_crypto_paper WHERE status = 'closed' GROUP BY strategy").all() as { strategy: string; n: number; s: number }[];
  return new Map(rows.map((r) => [r.strategy, { n: r.n, sumUsd: r.s }]));
}

export interface CryptoDemoPosition {
  id: number;
  name: string;
  pair: string;
  side: 'long' | 'short';
  entry: number;
  sizeUsd: number;
  openedAt: number;
  /** open: the last price, the levels, the time it ends at the latest */
  last: number | null;
  stop: number | null;
  target: number | null;
  holdUntil: number | null;
  /** closed */
  exit: number | null;
  closedAt: number | null;
  reason: string | null;
  feeUsd: number;
  fundingUsd: number;
  pnlUsd: number;
  pnlPct: number;
}

export interface CryptoDemoBoard {
  startUsd: number;
  /** the closed trades' result on the start */
  realizedUsd: number;
  /** the open positions at their last price, fees and funding so far */
  openPnlUsd: number;
  equityUsd: number;
  closedN: number;
  winRate: number | null;
  /** the mean result of a closed trade, $ */
  expectancyUsd: number | null;
  feesUsd: number;
  fundingUsd: number;
  /** the deepest fall from the account's best value, the open positions counted */
  maxDrawdownPct: number;
  /** most of the open positions stand on one side: the coins move together, so it is nearly one bet */
  oneWay: { side: 'long' | 'short'; n: number; of: number } | null;
  /** what BTC did while the account traded (to the last close when nothing is open), %: a result means little without it */
  btcPct: number | null;
  admitted: number;
  rules: { share: number; maxOpen: number; feePct: number; slipPct: number };
  open: CryptoDemoPosition[];
  closed: CryptoDemoPosition[];
  curve: { at: number; equityUsd: number }[];
  byStrategy: { name: string; n: number; sumUsd: number }[];
}

const posOf = (p: PosRow): CryptoDemoPosition => {
  const openPnl = (): number => {
    const gross = p.side === 'long' ? p.qty * (p.last - p.entry) : p.qty * (p.entry - p.last);
    return gross - p.fee_usd + p.funding_usd;
  };
  const pnlUsd = p.status === 'closed' ? (p.pnl_usd ?? 0) : openPnl();
  return {
    id: p.id,
    name: p.name,
    pair: p.pair,
    side: p.side,
    entry: p.entry,
    sizeUsd: p.size_usd,
    openedAt: p.opened_at,
    last: p.status === 'open' ? p.last : null,
    stop: p.status === 'open' ? p.stop0 : null,
    target: p.status === 'open' ? p.target : null,
    holdUntil: p.status === 'open' ? p.hold_until : null,
    exit: p.exit,
    closedAt: p.closed_at,
    reason: p.reason,
    feeUsd: p.fee_usd,
    fundingUsd: p.funding_usd,
    pnlUsd,
    pnlPct: (pnlUsd / p.size_usd) * 100,
  };
};

function btcSince(db: Db): number | null {
  const first = (db.prepare('SELECT MIN(opened_at) AS t FROM pulse_crypto_paper').get() as { t: number | null }).t;
  if (first === null || !hasTable(db, 'pulse_bars')) return null;
  const close = db.prepare("SELECT c FROM pulse_bars WHERE pair = 'BTCUSDT' AND t <= ? ORDER BY t DESC LIMIT 1");
  const then = close.get(first - CRYPTO.hour) as { c: number } | undefined;
  const { open, last } = db.prepare("SELECT SUM(status = 'open') AS open, MAX(closed_at) AS last FROM pulse_crypto_paper").get() as { open: number; last: number | null };
  const now = close.get(open || last === null ? Number.MAX_SAFE_INTEGER : last - CRYPTO.hour) as { c: number } | undefined;
  return then && now ? Math.round((now.c / then.c - 1) * 1000) / 10 : null;
}

export function cryptoDemoBoard(db: Db): CryptoDemoBoard {
  const empty: CryptoDemoBoard = {
    startUsd: CDEMO.startUsd,
    realizedUsd: 0,
    openPnlUsd: 0,
    equityUsd: CDEMO.startUsd,
    closedN: 0,
    winRate: null,
    expectancyUsd: null,
    feesUsd: 0,
    fundingUsd: 0,
    maxDrawdownPct: 0,
    oneWay: null,
    btcPct: null,
    admitted: 0,
    rules: { share: CDEMO.share, maxOpen: CDEMO.maxOpen, feePct: CDEMO.feePct, slipPct: CDEMO.slipPct },
    open: [],
    closed: [],
    curve: [],
    byStrategy: [],
  };
  if (!hasTable(db, 'pulse_crypto_paper')) return empty;
  const open = (db.prepare("SELECT * FROM pulse_crypto_paper WHERE status = 'open' ORDER BY opened_at DESC").all() as PosRow[]).map(posOf);
  const closedRows = db.prepare("SELECT * FROM pulse_crypto_paper WHERE status = 'closed' ORDER BY closed_at").all() as PosRow[];
  const closed = closedRows.map(posOf);
  const realizedUsd = closed.reduce((a, p) => a + p.pnlUsd, 0);
  const openPnlUsd = open.reduce((a, p) => a + p.pnlUsd, 0);
  const hours = hasTable(db, 'pulse_crypto_equity') ? (db.prepare('SELECT hour, equity, low FROM pulse_crypto_equity ORDER BY hour').all() as { hour: number; equity: number; low: number }[]) : [];
  // before the first hourly value only the closed trades are known; after it the account itself, and its value now
  let eq = CDEMO.startUsd;
  const past = closed.map((p) => ({ at: p.closedAt ?? p.openedAt, value: (eq += p.pnlUsd), low: eq })).filter((p) => !hours.length || p.at < hours[0]!.hour);
  const equityUsd = CDEMO.startUsd + realizedUsd + openPnlUsd;
  const line = [...past, ...hours.map((h) => ({ at: h.hour, value: h.equity, low: h.low }))];
  let top = CDEMO.startUsd,
    dd = 0;
  for (const p of [...line, { at: 0, value: equityUsd, low: equityUsd }]) {
    top = Math.max(top, p.value);
    dd = Math.max(dd, ((top - p.low) / top) * 100);
  }
  const curve = line.map((p) => ({ at: p.at, equityUsd: Math.round(p.value * 100) / 100 }));
  const longs = open.filter((p) => p.side === 'long').length;
  const most = Math.max(longs, open.length - longs);
  const by = new Map<string, { name: string; n: number; sumUsd: number }>();
  for (const p of closed) {
    const b = by.get(p.name) ?? { name: p.name, n: 0, sumUsd: 0 };
    b.n += 1;
    b.sumUsd += p.pnlUsd;
    by.set(p.name, b);
  }
  const wins = closed.filter((p) => p.pnlUsd > 0).length;
  return {
    ...empty,
    realizedUsd,
    openPnlUsd,
    equityUsd,
    closedN: closed.length,
    winRate: closed.length ? Math.round((wins / closed.length) * 100) : null,
    expectancyUsd: closed.length ? realizedUsd / closed.length : null,
    feesUsd: [...closed, ...open].reduce((a, p) => a + p.feeUsd, 0),
    fundingUsd: [...closed, ...open].reduce((a, p) => a + p.fundingUsd, 0),
    maxDrawdownPct: Math.round(dd * 10) / 10,
    oneWay: open.length >= 3 && most / open.length >= 0.8 ? { side: longs === most ? 'long' : 'short', n: most, of: open.length } : null,
    btcPct: btcSince(db),
    admitted: (db.prepare("SELECT COUNT(*) AS n FROM pulse_crypto_lab WHERE status = 'admitted'").get() as { n: number }).n,
    open,
    closed: closed.slice(-40).reverse(),
    curve,
    byStrategy: [...by.values()].sort((a, b) => b.sumUsd - a.sumUsd),
  };
}
