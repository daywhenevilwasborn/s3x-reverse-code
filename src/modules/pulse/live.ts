import { crowdHolds, guardHolds } from './backtest';
import { inSession, loadSolSeries, solFits, solTrendAt, type SolPoint } from './regime';
import type { AppContext } from '@main/core/context';
import { HARD_FLAGS, type RuleResult } from './checklist';
import { PaperDesk } from './paper';
import { applyRisk, dayPnl, dayStart } from './risk';
import type { Strategy } from './backtest';
import { labAdmitted } from './lab';
import { driftGate } from './drift';
import { stressGate } from './stress';

/**
 * The proven strategies trade the demo account by themselves.
 * A memecoin's moment lasts minutes, a model asked every hour sees it gone; so the code checks every minute whether a
 * strategy the history admitted (backtest.ts verdictOf) fires on a live coin, and enters under the risk rules.
 * Nothing is admitted → nothing is entered here: the learning goes on in the lab (lab.ts) and its learning trades
 * (shadow.ts); the demo account is the exam, spent only on what the forward test proved.
 */

export interface LiveCoin {
  id: number;
  symbol: string;
  ageMin: number;
  volH1: number | null;
  mcapUsd: number | null;
  /** the pool's liquidity now, USD */
  liqUsd?: number | null;
  score: number | null;
  rules: RuleResult[];
  checked: boolean;
  rugged: boolean;
  /** price change over the last `min` minutes, %, or null when no price that old is known */
  move: (min: number) => number | null;
  /** how far the price is below the highest price seen for the coin, %, or null when unknown */
  fromPeak?: () => number | null;
  /** high over low of the price over the last `min` minutes, %, with how many points it rests on; null when unknown */
  range?: (min: number) => { pct: number; n: number } | null;
  /** the volume traded since the launch, USD (the coins the lab trades are under a day old: their 24 h volume is all of it) */
  cumVolUsd?: number | null;
  /** the moment of the decision (for the session) and SOL's change over the last hours (regime.ts) */
  nowMs?: number;
  solTrend?: () => number | null;
}

/** Does the strategy's entry hold for this coin now? The live twin of signalOf. Null = yes, text = why not. */
export function liveSignal(s: Strategy, c: LiveCoin): string | null {
  const e = s.entry;
  if (c.rugged) return 'rugged';
  if (e.random || s.baseline) return 'эталон не торгует';
  if (e.check) {
    if (!c.checked || (c.score ?? 0) < e.check.minScore) return `оценка ${c.score ?? '—'} < ${e.check.minScore}`;
    if (e.check.noHardFlags && c.rules.some((r) => r.state === 'bad' && HARD_FLAGS.has(r.id))) return 'красные флаги';
  }
  if (c.ageMin < e.minAgeMin || c.ageMin > e.maxAgeMin) return `возраст ${Math.round(c.ageMin)} мин вне ${e.minAgeMin}–${e.maxAgeMin}`;
  if (e.minVolUsd1h && (c.volH1 ?? 0) < e.minVolUsd1h) return `объём за час ${Math.round(c.volH1 ?? 0)} < ${e.minVolUsd1h}`;
  if (e.move) {
    const m = c.move(e.move.min);
    if (m === null) return `нет цены ${e.move.min} мин назад`;
    if (m < e.move.fromPct || m > e.move.toPct) return `за ${e.move.min} мин ${Math.round(m)}% вне ${e.move.fromPct}…${e.move.toPct}%`;
  }
  if (e.mcap && (c.mcapUsd === null || c.mcapUsd < e.mcap.from || c.mcapUsd > e.mcap.to)) return 'капитализация вне окна';
  if (e.dip) {
    const d = c.fromPeak?.() ?? null;
    if (d === null) return 'пик цены неизвестен';
    if (d < e.dip.fromPct || d > e.dip.toPct) return `от пика −${Math.round(d)}% вне ${e.dip.fromPct}…${e.dip.toPct}%`;
  }
  if (e.devClean) {
    if (!c.checked) return 'не проверена: прошлое дева неизвестно';
    if (c.rules.some((r) => r.id === 'devHistory' && r.state === 'bad')) return 'дев уже рагал или запускает пачками';
  }
  if (e.cumVolUsd && (c.cumVolUsd ?? 0) < e.cumVolUsd) return `объём с запуска ${Math.round(c.cumVolUsd ?? 0)} < ${e.cumVolUsd}`;
  if (e.base) {
    const d = c.fromPeak?.() ?? null;
    if (d === null) return 'пик цены неизвестен';
    if (d < e.base.ddMin) return `от пика −${Math.round(d)}% < ${e.base.ddMin}%: слива ещё не было`;
    const r = c.range?.(e.base.min) ?? null;
    // three points at least, as on the candles: two prices are a line, not a base
    if (!r || r.n < 3) return `мало цен за ${e.base.min} мин`;
    if (r.pct > e.base.rangePct) return `за ${e.base.min} мин ходит на ${Math.round(r.pct)}% > ${e.base.rangePct}%: ещё не успокоилась`;
  }
  if (e.liq && !((c.liqUsd ?? 0) >= e.liq.from && (c.liqUsd ?? 0) <= e.liq.to)) return 'ликвидность вне окна';
  if (e.guard && !guardHolds(e.guard, c.checked ? c.rules : null)) return 'антираг: топ-10 / инсайдеры / связанные выше порога';
  if (e.crowd && !crowdHolds(e.crowd, c.checked ? { score: c.score, rules: c.rules } : null)) return 'держатели размазаны или оценка слишком «чистая»';
  if (e.session && !inSession(c.nowMs ?? Date.now(), e.session)) return `не та сессия (${e.session.fromH}–${e.session.toH} UTC)`;
  if (e.sol && !solFits(e.sol, c.solTrend?.() ?? null)) return e.sol === 'up' ? 'SOL не растёт' : 'SOL не падает';
  return null;
}

const parseRules = (s: string | null): RuleResult[] => {
  try {
    return s ? (JSON.parse(s) as RuleResult[]) : [];
  } catch {
    return [];
  }
};

// SOL's recent way, read once a minute for all the coins of that minute
let solCache: { at: number; series: SolPoint[] } | null = null;
function solNow(ctx: AppContext, now: number): number | null {
  if (!solCache || Math.abs(now - solCache.at) > 60_000) solCache = { at: now, series: loadSolSeries(ctx.db) };
  return solTrendAt(solCache.series, now);
}

/** A live coin from the database: the latest numbers and the price snapshots for its recent move. */
export function liveCoin(ctx: AppContext, id: number): LiveCoin | null {
  const t = ctx.db
    .prepare('SELECT id, symbol, created_at, first_seen_at, vol_h1, vol_h24, mcap_usd, liquidity_usd, price_usd, score, checklist, rugged FROM pulse_tokens WHERE id = ?')
    .get(id) as
    | {
        id: number;
        symbol: string;
        created_at: string | null;
        first_seen_at: string;
        vol_h1: number | null;
        vol_h24: number | null;
        mcap_usd: number | null;
        liquidity_usd: number | null;
        price_usd: number | null;
        score: number | null;
        checklist: string | null;
        rugged: number;
      }
    | undefined;
  if (!t) return null;
  const now = ctx.clock.now().getTime();
  const snap = ctx.db.prepare('SELECT at, price_usd FROM pulse_snapshots WHERE token_id = ? AND at <= ? AND price_usd > 0 ORDER BY at DESC LIMIT 1');
  const moves = new Map<number, number | null>();
  let peak: number | null | undefined;
  return {
    nowMs: now,
    solTrend: () => solNow(ctx, now),
    id: t.id,
    symbol: t.symbol,
    ageMin: (now - new Date(t.created_at ?? t.first_seen_at).getTime()) / 60_000,
    volH1: t.vol_h1,
    cumVolUsd: t.vol_h24 ?? t.vol_h1,
    mcapUsd: t.mcap_usd,
    liqUsd: t.liquidity_usd,
    score: t.score,
    rules: parseRules(t.checklist),
    checked: t.checklist !== null,
    rugged: t.rugged === 1,
    move: (min) => {
      if (!t.price_usd) return null;
      if (moves.has(min)) return moves.get(min)!;
      const r = snap.get(t.id, new Date(now - min * 60_000).toISOString()) as { at: string; price_usd: number } | undefined;
      // a price far older than asked says nothing about the last minutes
      const v = !r || now - new Date(r.at).getTime() > (min + 10) * 60_000 ? null : (t.price_usd / r.price_usd - 1) * 100;
      moves.set(min, v);
      return v;
    },
    fromPeak: () => {
      if (!t.price_usd) return null;
      if (peak === undefined) {
        const r = ctx.db.prepare('SELECT MAX(price_usd) AS p, COUNT(*) AS n FROM pulse_snapshots WHERE token_id = ? AND price_usd > 0').get(t.id) as { p: number | null; n: number };
        // two points are not a story: the peak needs a few snapshots
        peak = r.n >= 3 && r.p ? Math.max(r.p, t.price_usd) : null;
      }
      return peak ? (1 - t.price_usd / peak) * 100 : null;
    },
    range: (min) => {
      if (!t.price_usd) return null;
      const r = ctx.db
        .prepare('SELECT MAX(price_usd) AS hi, MIN(price_usd) AS lo, COUNT(*) AS n FROM pulse_snapshots WHERE token_id = ? AND at >= ? AND price_usd > 0')
        .get(t.id, new Date(now - min * 60_000).toISOString()) as { hi: number | null; lo: number | null; n: number };
      if (!r.n || !r.hi || !r.lo) return { pct: 0, n: 1 };
      const hi = Math.max(r.hi, t.price_usd);
      const lo = Math.min(r.lo, t.price_usd);
      return { pct: (hi / lo - 1) * 100, n: r.n + 1 };
    },
  };
}

/** at most this many code entries a minute, and never more open positions than this */
// more admitted strategies, more positions; the money is still capped by the risk rules (≤ 10% of the account open)
export const AUTO = { perTick: 3, maxOpen: 10, minSizeSol: 0.05 };

/** One minute of the proven strategies on the live coins. Returns what was entered. */
export async function autoTrade(ctx: AppContext): Promise<string[]> {
  const ok = labAdmitted(ctx.db);
  if (!ok.length) return [];
  // the market stopped looking like the one the strategies were admitted on: nothing new opens (drift.ts)
  if (driftGate(ctx).hold) return [];
  // the market's alarm (stress.ts): smaller steps when it falls, none when it crashes
  const stress = stressGate(ctx);
  if (stress.size <= 0) return [];
  const desk = new PaperDesk(ctx);
  const maxAge = Math.max(...ok.map((s) => s.entry.maxAgeMin));
  const since = new Date(ctx.clock.now().getTime() - maxAge * 60_000).toISOString();
  const ids = ctx.db
    .prepare(
      `SELECT id FROM pulse_tokens WHERE rugged = 0 AND COALESCE(created_at, first_seen_at) >= ? AND COALESCE(vol_h1, 0) >= 2000
         AND id NOT IN (SELECT token_id FROM pulse_paper_trades WHERE token_id IS NOT NULL)
       ORDER BY vol_h1 DESC LIMIT 80`,
    )
    .all(since) as { id: number }[];
  const out: string[] = [];
  for (const { id } of ids) {
    if (out.length >= AUTO.perTick) break;
    const c = liveCoin(ctx, id);
    if (!c) continue;
    const s = ok.find((x) => liveSignal(x, c) === null);
    if (!s) continue;
    const b = desk.board();
    if (b.open.length >= AUTO.maxOpen) break;
    const openCostSol = b.open.reduce((a, o) => a + o.costSol, 0);
    const v = applyRisk(Number.POSITIVE_INFINITY, s.sl >= 100 ? null : s.sl, { equitySol: b.equitySol, openCostSol, dayPnlSol: dayPnl(ctx.db, dayStart(ctx.clock.now())) }, AUTO.minSizeSol);
    if (!v.sizeSol) break;
    const size = Math.floor(v.sizeSol * stress.size * 1000) / 1000;
    if (!size) break;
    try {
      const t = await desk.buy({
        tokenId: c.id,
        sizeSol: size,
        reason: `${s.name}: сработал вход стратегии, допущенной учебными сделками вперёд (${s.about})`,
        takeProfitPct: s.tp,
        stopLossPct: s.sl >= 100 ? null : s.sl,
        by: `code:${s.id}`,
        strategy: s.id,
        holdMin: s.holdMin,
        ...(s.trail ? { trailPct: s.trail, trailArmPct: s.trailArm ?? 0 } : {}),
        ...(s.half ? { halfPct: s.half } : {}),
      });
      out.push(`${t.symbol}: ${s.id}, ${t.costSol.toFixed(3)} SOL`);
    } catch {
      // no route or no cash: the next coin
    }
  }
  return out;
}
