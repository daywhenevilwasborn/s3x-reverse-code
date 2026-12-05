import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import { netPnl, type Friction, type Strategy } from './backtest';
import { labForward, labLive } from './lab';
import { liveCoin, liveSignal, type LiveCoin } from './live';

/**
 * The learning trades (29.11, Lelouch: «чтобы постоянно была торговля … иначе по 3 процента в сутки мы будем идти очень
 * долго»). The demo account is the exam: it trades only what is proven, under the risk rules and the daily stop. The
 * learning goes here instead, without those limits: every strategy of the shadow and the admitted opens a virtual trade
 * on every live coin where its entry fires, at the live price, and closes it by its own take, stop, trailing stop or time,
 * at the same costs as the history (a fixed 0.2 SOL). Hundreds of trades a day, forward in time — the one test a search
 * over the past cannot fool.
 */
export const SHADOW = {
  /** a price older than this is not a price to enter at */
  freshMs: 4 * 60_000,
  /** a coin whose price stopped updating for this long while the time ran out sells for half its last price */
  staleMs: 30 * 60_000,
  maxOpensPerTick: 80,
  coinsPerTick: 150,
  sizeSol: 0.2,
  /** a mark this many times above the best seen is ignored */
  maxJump: 10,
};

interface OpenRow {
  id: number;
  strategy: string;
  token_id: number;
  entry_price: number;
  liq_usd: number | null;
  tp: number;
  sl: number;
  trail: number | null;
  trail_arm: number | null;
  hold_until: string;
  best_mult: number;
  last_mult: number;
  marked_at: string | null;
  price_usd: number | null;
  updated_at: string | null;
  rugged: number | null;
  liquidity_usd: number | null;
  half: number | null;
  half_mult: number | null;
}

/** Whether the half of a learning trade is sold now: the multiple it sells at (the level asked), or null. Pure. */
export function shadowHalf(t: { half: number | null; halfMult: number | null; tp: number }, mult: number | null, stale: boolean): number | null {
  if (!t.half || t.halfMult !== null || mult === null || stale) return null;
  // a take at or below the half's level ends the whole trade first
  if (t.tp < 100_000 && t.tp <= t.half) return null;
  return mult >= 1 + t.half / 100 ? 1 + t.half / 100 : null;
}

/** How a learning trade ends now, or null while it lives on. Pure, for the tests. */
export function shadowExit(
  t: { tp: number; sl: number; trail: number | null; trailArm: number | null; holdUntil: number; best: number; last?: number; half?: number | null; halfMult?: number | null },
  mult: number | null,
  now: number,
  stale: boolean,
  rugged: boolean,
): { mult: number; reason: string } | null {
  const hm = t.halfMult ?? null;
  // with the half sold, the trade's result is half of each, and the rest's stop is the entry
  const done = (m: number, reason: string) => (hm === null ? { mult: m, reason } : { mult: 0.5 * hm + 0.5 * m, reason: `½ на +${t.half}% · ${reason}` });
  // 04.12: a rug sells for nothing — the demo account gets no route and closes at 0, so the learning trade does too
  if (rugged) return done(0, 'обвал (rug)');
  if (mult !== null && !stale) {
    if (hm !== null && mult <= 1) return done(mult, 'безубыток');
    if (t.sl < 100 && mult <= 1 - t.sl / 100) return done(mult, 'стоп');
    if (t.trail && t.best >= 1 + (t.trailArm ?? 0) / 100 && mult <= t.best * (1 - t.trail / 100)) return done(mult, 'трейлинг');
    // the take fills at the take (a price seen once a minute may have flown past it; count only what was asked)
    if (t.tp < 100_000 && mult >= 1 + t.tp / 100) return done(1 + t.tp / 100, 'тейк');
  }
  if (now >= t.holdUntil) {
    // no price now (a print we refused, or none at all): the last price we trusted, not zero — zero counted a living coin as −100%
    const known = mult ?? t.last ?? 1;
    if (stale) return done(known * 0.5, 'торги затихли');
    return done(known, 'время');
  }
  return null;
}

/** The pool is gone: liquidity under $500, or under 5% of what it was at the entry. */
export function liquidityPulled(atEntry: number | null, now: number | null): boolean {
  if (now === null || now === undefined) return false;
  return now < Math.max(500, (atEntry ?? 0) * 0.05);
}

/** Marks every open learning trade at the live price and closes those whose exit came. Returns how many closed. */
export function markShadow(ctx: AppContext, fr: Friction, solUsd: number, upSince = 0): number {
  const db = ctx.db;
  const now = ctx.clock.now().getTime();
  const at = nowIso(ctx.clock);
  const open = db
    .prepare(
      `SELECT s.id, s.strategy, s.token_id, s.entry_price, s.liq_usd, s.tp, s.sl, s.trail, s.trail_arm, s.hold_until, s.best_mult, s.last_mult, s.marked_at,
              s.half, s.half_mult, t.price_usd, t.updated_at, t.rugged, t.liquidity_usd
       FROM pulse_shadow s LEFT JOIN pulse_tokens t ON t.id = s.token_id WHERE s.status = 'open'`,
    )
    .all() as OpenRow[];
  const mark = db.prepare('UPDATE pulse_shadow SET best_mult = ?, last_mult = ?, marked_at = ? WHERE id = ?');
  const close = db.prepare("UPDATE pulse_shadow SET status = 'closed', closed_at = ?, exit_mult = ?, exit_reason = ?, pnl_pct = ?, last_mult = ?, best_mult = ? WHERE id = ?");
  const markRug = db.prepare('UPDATE pulse_tokens SET rugged = 1 WHERE id = ?');
  const markHalf = db.prepare('UPDATE pulse_shadow SET half_mult = ? WHERE id = ?');
  const voidGap = db.prepare("UPDATE pulse_shadow SET status = 'void', closed_at = ?, exit_reason = ? WHERE id = ?");
  // the first minutes after REVERSE woke up (a restart, an update): prices are still the ones from before it slept
  const waking = now - upSince < SHADOW.staleMs;
  let closed = 0;
  for (const r of open) {
    // nobody watched this trade for a while (REVERSE was off): its stops and takes may have fired unseen, so it does not count —
    // neither as a win nor as a loss (the gap has nothing to do with the strategy, so leaving it out bends nothing)
    if (r.marked_at && now - Date.parse(r.marked_at) > SHADOW.staleMs) {
      voidGap.run(at, 'REVERSE был выключен — сделка не считается', r.id);
      continue;
    }
    // just woke up and this coin has no price from after the wake: wait for one instead of judging an old one
    if (waking && (!r.updated_at || Date.parse(r.updated_at) < upSince)) continue;
    const stale = !r.updated_at || now - Date.parse(r.updated_at) > SHADOW.staleMs;
    const seen = r.price_usd && r.price_usd > 0 ? r.price_usd / r.entry_price : null;
    // a price far above anything seen a minute ago is a print nobody could trade at (backtest.ts cleanCandles): not a price
    const mult = seen !== null && seen > SHADOW.maxJump * Math.max(1, r.last_mult, r.best_mult) ? null : seen;
    const best = mult !== null && !stale ? Math.max(r.best_mult, mult) : r.best_mult;
    // 04.12: the pool drained while the last price still shows (the demo account found «no route» on coins the learning
    // trades closed at the take): a liquidity pull is a rug, whatever RugCheck said when the coin was checked
    const pulled = liquidityPulled(r.liq_usd, r.liquidity_usd);
    if (pulled && r.rugged !== 1) markRug.run(r.token_id);
    // the half first: sold at its level this minute, the rest is judged from the next one with its stop at the entry
    const half = pulled || r.rugged === 1 ? null : shadowHalf({ half: r.half, halfMult: r.half_mult, tp: r.tp }, mult, stale);
    if (half !== null) {
      markHalf.run(half, r.id);
      mark.run(best, mult ?? r.last_mult, at, r.id);
      continue;
    }
    const x = shadowExit(
      { tp: r.tp, sl: r.sl, trail: r.trail, trailArm: r.trail_arm, holdUntil: Date.parse(r.hold_until), best: r.best_mult, last: r.last_mult, half: r.half, halfMult: r.half_mult },
      mult,
      now,
      stale,
      r.rugged === 1 || pulled,
    );
    if (!x) {
      mark.run(best, mult ?? r.last_mult, at, r.id);
      continue;
    }
    const pnl = (netPnl(SHADOW.sizeSol, x.mult, r.liq_usd ?? 20_000, solUsd, fr) / (SHADOW.sizeSol + fr.prioritySol)) * 100;
    close.run(at, x.mult, x.reason, Math.round(pnl * 100) / 100, x.mult, best, r.id);
    closed++;
  }
  return closed;
}

/** Opens a learning trade for every live strategy whose entry fires on a live coin it has not traded yet. */
export function openShadow(ctx: AppContext, strategies: Strategy[]): string[] {
  const db = ctx.db;
  if (!strategies.length) return [];
  const now = ctx.clock.now().getTime();
  const at = nowIso(ctx.clock);
  const maxAge = Math.max(...strategies.map((s) => s.entry.maxAgeMin));
  const minVol = Math.min(...strategies.map((s) => s.entry.minVolUsd1h ?? 0));
  const coins = db
    .prepare(
      `SELECT id, symbol, price_usd, liquidity_usd FROM pulse_tokens
       WHERE rugged = 0 AND price_usd > 0 AND updated_at >= ? AND COALESCE(created_at, first_seen_at) >= ? AND COALESCE(vol_h1, 0) >= ?
       ORDER BY vol_h1 DESC LIMIT ?`,
    )
    .all(new Date(now - SHADOW.freshMs).toISOString(), new Date(now - maxAge * 60_000).toISOString(), minVol, SHADOW.coinsPerTick) as { id: number; symbol: string; price_usd: number; liquidity_usd: number | null }[];
  if (!coins.length) return [];
  const had = new Set(
    (db.prepare(`SELECT strategy || ':' || token_id AS k FROM pulse_shadow WHERE token_id IN (${coins.map(() => '?').join(',')})`).all(...coins.map((c) => c.id)) as { k: string }[]).map((r) => r.k),
  );
  const put = db.prepare(
    'INSERT OR IGNORE INTO pulse_shadow (strategy, token_id, symbol, opened_at, entry_price, liq_usd, tp, sl, trail, trail_arm, hold_until, marked_at, half) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const out: string[] = [];
  for (const c of coins) {
    let live: LiveCoin | null | undefined;
    for (const s of strategies) {
      if (out.length >= SHADOW.maxOpensPerTick) return out;
      if (had.has(`${s.id}:${c.id}`)) continue;
      // the cheap checks first; the coin's story is read once and only when some strategy may want it
      if (live === undefined) live = liveCoin(ctx, c.id);
      if (!live || liveSignal(s, live) !== null) continue;
      put.run(s.id, c.id, c.symbol, at, c.price_usd, c.liquidity_usd, s.tp, s.sl, s.trail ?? null, s.trail ? (s.trailArm ?? 0) : null, new Date(now + s.holdMin * 60_000).toISOString(), at, s.half ?? null);
      out.push(`${c.symbol}: ${s.id}`);
    }
  }
  return out;
}

/** One minute of learning trades: mark and close, open the new signals, then the ladder of the strategies. */
export function shadowStep(ctx: AppContext, fr: Friction, solUsd: number, upSince = 0): { closed: number; opened: number; ladder: string[] } {
  const closed = markShadow(ctx, fr, solUsd, upSince);
  const opened = openShadow(ctx, labLive(ctx.db)).length;
  const ladder = closed ? labForward(ctx) : [];
  // closed learning trades of dropped strategies are kept a week (the board shows them), then let go
  ctx.db
    .prepare("DELETE FROM pulse_shadow WHERE status = 'closed' AND closed_at < ? AND strategy IN (SELECT id FROM pulse_lab WHERE status = 'dropped')")
    .run(new Date(ctx.clock.now().getTime() - 7 * 86_400_000).toISOString());
  return { closed, opened, ladder };
}
