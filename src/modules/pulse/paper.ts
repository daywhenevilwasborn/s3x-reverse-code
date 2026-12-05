import { DeskError } from '@shared/ipc';
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import { SOL_MINT } from './sources';

/**
 * The paper account. Nothing here holds keys or signs: a «buy» asks Jupiter how many tokens that much SOL would bring
 * right now through the real pools (GET /quote, read-only), takes off the platform fee, the priority fee and a haircut
 * for the move between quote and block, and writes the position down. Every mark and every «sell» asks the same way in
 * reverse. A coin no route can sell is worth nothing — that is the memecoin market, and the paper must not hide it.
 */
export const JUP_QUOTE = 'https://lite-api.jup.ag/swap/v1/quote';
const LAMPORTS = 1e9;
/** a coin whose sell quote finds no route this many marks in a row is written off */
const DEAD_AFTER = 3;
const START_SOL = 10;

export interface PaperQuote {
  outRaw: bigint;
  impactPct: number | null;
}

/** Jupiter quote: how much of `outMint` `amountRaw` of `inMint` brings now; null when no route exists. */
export function parseQuote(json: unknown): PaperQuote | null {
  const j = (json ?? {}) as {
    outAmount?: unknown;
    priceImpactPct?: unknown;
    error?: unknown;
    errorCode?: unknown;
  };
  if (j.error || j.errorCode || typeof j.outAmount !== 'string' || !/^\d+$/.test(j.outAmount)) return null;
  const impact = typeof j.priceImpactPct === 'string' || typeof j.priceImpactPct === 'number' ? Number(j.priceImpactPct) : NaN;
  // Jupiter gives the impact as a fraction (0.015 = 1.5%)
  return {
    outRaw: BigInt(j.outAmount),
    impactPct: Number.isFinite(impact) ? Math.round(impact * 10_000) / 100 : null,
  };
}

export interface PaperAccount {
  startSol: number;
  cashSol: number;
  feePct: number;
  prioritySol: number;
  haircutPct: number;
  createdAt: string;
  resets: number;
}

export interface PaperTrade {
  id: number;
  tokenId: number | null;
  mint: string;
  symbol: string;
  stage: string;
  openedBy: string;
  reason: string;
  scoreAtEntry: number | null;
  mcapAtEntry: number | null;
  fearGreed: number | null;
  openedAt: string;
  costSol: number;
  sizeSol: number;
  impactPct: number | null;
  takeProfitPct: number | null;
  stopLossPct: number | null;
  status: 'open' | 'closed';
  valueSol: number | null;
  markedAt: string | null;
  bestPct: number | null;
  worstPct: number | null;
  noRoute: number;
  closedAt: string | null;
  exitSol: number | null;
  exitReason: string | null;
  pnlSol: number | null;
  pnlPct: number | null;
  /** what a half sold early brought (already on the account); `valueSol` of an open trade counts it in, as its worth */
  halfSol?: number | null;
}

export interface PaperStats {
  closed: number;
  wins: number;
  winRate: number | null;
  pnlSol: number;
  avgWinPct: number | null;
  avgLossPct: number | null;
  /** gross wins over gross losses; > 1 means the account earns */
  profitFactor: number | null;
  /** the deepest fall of the account from its best, % */
  maxDrawdownPct: number;
  /** written off: no route to sell */
  deadCoins: number;
  // by volume, not by count (Lelouch 28.11): what a win brings and a loss takes, in SOL
  avgWinSol: number | null;
  /** negative */
  avgLossSol: number | null;
  /** the average result of one trade, SOL: > 0 means the way of trading earns, whatever the win rate */
  expectancySol: number | null;
  /** average win over average loss, in SOL */
  payoff: number | null;
  /** the win rate this payoff needs just to break even, % */
  breakEvenWinRate: number | null;
  /** the worst single trade, SOL (negative), and the share of the account it took at that moment */
  worstSol: number | null;
  worstPctOfEquity: number | null;
}

export interface PaperBoard {
  account: PaperAccount;
  equitySol: number;
  open: PaperTrade[];
  closed: PaperTrade[];
  stats: PaperStats;
  /** the account's value after each closed trade, for the curve */
  curve: { at: string; equitySol: number }[];
}

interface TradeRow {
  id: number;
  token_id: number | null;
  mint: string;
  symbol: string;
  stage: string;
  opened_by: string;
  reason: string;
  score_at_entry: number | null;
  mcap_at_entry: number | null;
  fear_greed: number | null;
  opened_at: string;
  cost_sol: number;
  size_sol: number;
  tokens_raw: string;
  impact_pct: number | null;
  take_profit_pct: number | null;
  stop_loss_pct: number | null;
  status: 'open' | 'closed';
  value_sol: number | null;
  marked_at: string | null;
  best_pct: number | null;
  worst_pct: number | null;
  no_route: number;
  closed_at: string | null;
  exit_sol: number | null;
  exit_reason: string | null;
  pnl_sol: number | null;
  pnl_pct: number | null;
  strategy?: string | null;
  hold_until?: string | null;
  trail_pct?: number | null;
  trail_arm_pct?: number | null;
  /** sell half at +half_pct% (05.12); half_sol = what the half brought, already back on the account */
  half_pct?: number | null;
  half_sol?: number | null;
}

const round = (n: number, d = 6) => Math.round(n * 10 ** d) / 10 ** d;

export class PaperDesk {
  private readonly db: Db;

  constructor(private readonly ctx: AppContext) {
    this.db = ctx.db;
  }

  private now(): string {
    return nowIso(this.ctx.clock);
  }

  private async quote(inMint: string, outMint: string, amountRaw: bigint): Promise<PaperQuote | null> {
    const url = `${JUP_QUOTE}?inputMint=${inMint}&outputMint=${outMint}&amount=${amountRaw.toString()}&slippageBps=500`;
    const res = await this.ctx.http(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    // 400 with "no route" is an answer (the coin cannot be traded), anything else is the source failing
    if (res.status === 400 || res.status === 404) return null;
    if (!res.ok) throw new Error(`Jupiter: HTTP ${res.status}`);
    return parseQuote(await res.json());
  }

  account(): PaperAccount {
    let r = this.db.prepare('SELECT * FROM pulse_paper_account WHERE id = 1').get() as
      | {
          start_sol: number;
          cash_sol: number;
          fee_pct: number;
          priority_sol: number;
          haircut_pct: number;
          created_at: string;
          reset_count: number;
        }
      | undefined;
    if (!r) {
      this.db.prepare('INSERT INTO pulse_paper_account (id, start_sol, cash_sol, created_at) VALUES (1, ?, ?, ?)').run(START_SOL, START_SOL, this.now());
      r = this.db.prepare('SELECT * FROM pulse_paper_account WHERE id = 1').get() as typeof r;
    }
    return {
      startSol: r!.start_sol,
      cashSol: r!.cash_sol,
      feePct: r!.fee_pct,
      prioritySol: r!.priority_sol,
      haircutPct: r!.haircut_pct,
      createdAt: r!.created_at,
      resets: r!.reset_count,
    };
  }

  /** what selling a raw amount brings after the fee, the priority fee and the haircut; null when no route */
  private async sellValue(mint: string, raw: bigint): Promise<number | null> {
    const a = this.account();
    const q = await this.quote(mint, SOL_MINT, raw);
    if (!q) return null;
    const sol = Number(q.outRaw) / LAMPORTS;
    return Math.max(0, round(sol * (1 - a.haircutPct / 100) * (1 - a.feePct / 100) - a.prioritySol));
  }

  async buy(input: {
    tokenId: number;
    sizeSol: number;
    reason: string;
    takeProfitPct: number | null;
    stopLossPct: number | null;
    by: string;
    strategy?: string;
    holdMin?: number;
    trailPct?: number;
    trailArmPct?: number;
    halfPct?: number;
  }): Promise<PaperTrade> {
    const a = this.account();
    const tok = this.db.prepare('SELECT id, mint, symbol, stage, score, checklist, mcap_usd, rugged FROM pulse_tokens WHERE id = ?').get(input.tokenId) as
      | {
          id: number;
          mint: string;
          symbol: string;
          stage: string;
          score: number | null;
          checklist: string | null;
          mcap_usd: number | null;
          rugged: number;
        }
      | undefined;
    if (!tok) throw new DeskError('NOT_FOUND', 'нет такого токена');
    if (tok.rugged) throw new DeskError('VALIDATION', 'монета помечена как rugged — её не купить');
    if (!input.reason.trim()) throw new DeskError('VALIDATION', 'нужна причина входа: журнал — то, на чём учимся');
    const cost = round(input.sizeSol + a.prioritySol);
    if (cost > a.cashSol + 1e-9) throw new DeskError('VALIDATION', `на демо-счёте ${a.cashSol.toFixed(3)} SOL, а нужно ${cost.toFixed(3)}`);
    const intoSwap = input.sizeSol * (1 - a.feePct / 100);
    const q = await this.quote(SOL_MINT, tok.mint, BigInt(Math.floor(intoSwap * LAMPORTS)));
    if (!q || q.outRaw <= 0n) throw new DeskError('VALIDATION', 'Jupiter не нашёл маршрута: эту монету сейчас не купить');
    // the fill comes out worse than the quote
    const got = (q.outRaw * BigInt(Math.round((100 - a.haircutPct) * 100))) / 10_000n;
    const fg = this.db.prepare('SELECT fear_greed FROM pulse_macro ORDER BY at DESC LIMIT 1').get() as { fear_greed: number | null } | undefined;
    const now = this.now();
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO pulse_paper_trades (token_id, mint, symbol, stage, opened_by, reason, rules_at_entry, score_at_entry, mcap_at_entry, fear_greed, opened_at,
             cost_sol, size_sol, tokens_raw, impact_pct, take_profit_pct, stop_loss_pct, value_sol, marked_at, best_pct, worst_pct)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, 0)`,
        )
        .run(
          tok.id,
          tok.mint,
          tok.symbol,
          tok.stage,
          input.by,
          input.reason.trim().slice(0, 500),
          tok.checklist,
          tok.score,
          tok.mcap_usd,
          fg?.fear_greed ?? null,
          now,
          cost,
          input.sizeSol,
          got.toString(),
          q.impactPct,
          input.takeProfitPct,
          input.stopLossPct,
        ).lastInsertRowid,
    );
    this.db.prepare('UPDATE pulse_paper_account SET cash_sol = cash_sol - ? WHERE id = 1').run(cost);
    if (input.strategy || input.holdMin)
      this.db
        .prepare('UPDATE pulse_paper_trades SET strategy = ?, hold_until = ? WHERE id = ?')
        .run(input.strategy ?? null, input.holdMin ? new Date(this.ctx.clock.now().getTime() + input.holdMin * 60_000).toISOString() : null, id);
    if (input.trailPct) this.db.prepare('UPDATE pulse_paper_trades SET trail_pct = ?, trail_arm_pct = ? WHERE id = ?').run(input.trailPct, input.trailArmPct ?? 0, id);
    if (input.halfPct) this.db.prepare('UPDATE pulse_paper_trades SET half_pct = ? WHERE id = ?').run(input.halfPct, id);
    // follow the coin from now on: its history is the trade's story
    this.db.prepare('UPDATE pulse_tokens SET tracked = 1 WHERE id = ?').run(tok.id);
    await this.mark(id).catch(() => undefined);
    return this.trade(id);
  }

  /** The current worth of one open position; closes it when a take-profit or stop-loss is reached. */
  async mark(id: number): Promise<PaperTrade> {
    const t = this.row(id);
    if (t.status !== 'open') return this.toTrade(t);
    const value = await this.sellValue(t.mint, BigInt(t.tokens_raw));
    const now = this.now();
    if (value === null) {
      const misses = t.no_route + 1;
      this.db.prepare('UPDATE pulse_paper_trades SET no_route = ?, marked_at = ?, value_sol = CASE WHEN ? >= ? THEN 0 ELSE value_sol END WHERE id = ?').run(misses, now, misses, DEAD_AFTER, id);
      if (misses >= DEAD_AFTER) return this.close(id, 0, 'не продаётся: нет маршрута (rug или мёртвый пул)');
      return this.trade(id);
    }
    // after the half, the position is the other half: its cost is half the cost, and its numbers are its own
    const halved = t.half_sol !== null && t.half_sol !== undefined;
    const basis = halved ? t.cost_sol / 2 : t.cost_sol;
    const pct = round(((value - basis) / basis) * 100, 2);
    // the half (05.12): sold at the market once the trade is half_pct% up, unless the take would end it all first
    if (!halved && t.half_pct && pct >= t.half_pct && (t.take_profit_pct === null || t.take_profit_pct > t.half_pct)) {
      const raw = BigInt(t.tokens_raw);
      const halfRaw = raw / 2n;
      const got = halfRaw > 0n ? await this.sellValue(t.mint, halfRaw) : null;
      if (got !== null) {
        const rest = Math.max(0, round(value - got));
        const restPct = round(((rest - t.cost_sol / 2) / (t.cost_sol / 2)) * 100, 2);
        this.db
          .prepare('UPDATE pulse_paper_trades SET tokens_raw = ?, half_sol = ?, value_sol = ?, marked_at = ?, no_route = 0, best_pct = ?, worst_pct = MIN(COALESCE(worst_pct, 0), ?) WHERE id = ?')
          .run((raw - halfRaw).toString(), got, rest, now, restPct, restPct, id);
        this.db.prepare('UPDATE pulse_paper_account SET cash_sol = cash_sol + ? WHERE id = 1').run(got);
        return this.trade(id);
      }
    }
    this.db
      .prepare('UPDATE pulse_paper_trades SET value_sol = ?, marked_at = ?, no_route = 0, best_pct = MAX(COALESCE(best_pct, ?), ?), worst_pct = MIN(COALESCE(worst_pct, ?), ?) WHERE id = ?')
      .run(value, now, pct, pct, pct, pct, id);
    if (t.take_profit_pct !== null && pct >= t.take_profit_pct) return this.close(id, value, `тейк-профит +${t.take_profit_pct}%`);
    // with the half sold, the rest may not turn into a loss: its stop is its entry
    if (halved && pct <= 0) return this.close(id, value, `безубыток после половины на +${t.half_pct}%`);
    if (t.stop_loss_pct !== null && pct <= -t.stop_loss_pct) return this.close(id, value, `стоп −${t.stop_loss_pct}%`);
    // the trailing stop: once the trade was this far up, a fall of trail% from its best sells (the winner ran, we keep most of it)
    if (t.trail_pct && t.best_pct !== null && t.best_pct >= (t.trail_arm_pct ?? 0)) {
      const best = Math.max(t.best_pct, pct);
      if (1 + pct / 100 <= (1 + best / 100) * (1 - t.trail_pct / 100)) return this.close(id, value, `трейлинг −${t.trail_pct}% от лучшей (+${Math.round(best)}%)`);
    }
    // the strategy was proven with this holding time: past it, the trade is closed as the history closed it
    if (t.hold_until && now >= t.hold_until) return this.close(id, value, 'время вышло');
    return this.trade(id);
  }

  async markAll(): Promise<number> {
    const open = this.db.prepare("SELECT id FROM pulse_paper_trades WHERE status = 'open' ORDER BY marked_at ASC LIMIT 25").all() as { id: number }[];
    for (const o of open) await this.mark(o.id);
    return open.length;
  }

  async sell(id: number, reason: string): Promise<PaperTrade> {
    const t = this.row(id);
    if (t.status !== 'open') throw new DeskError('VALIDATION', 'сделка уже закрыта');
    const value = await this.sellValue(t.mint, BigInt(t.tokens_raw));
    // no route: the honest price of an unsellable coin is zero
    return this.close(id, value ?? 0, reason.trim() || (value === null ? 'не продаётся: нет маршрута' : 'закрыта вручную'));
  }

  /** Closes a position: `restSol` is what selling what is still held brought; a half sold earlier is already on the account. */
  private close(id: number, restSol: number, reason: string): PaperTrade {
    const t = this.row(id);
    const half = t.half_sol ?? 0;
    const exitSol = round(restSol + half);
    const pnl = round(exitSol - t.cost_sol);
    this.db
      .prepare("UPDATE pulse_paper_trades SET status = 'closed', closed_at = ?, exit_sol = ?, exit_reason = ?, pnl_sol = ?, pnl_pct = ?, value_sol = ? WHERE id = ?")
      .run(this.now(), exitSol, (half ? `½ на +${t.half_pct}% (${half.toFixed(3)} SOL) · ${reason}` : reason).slice(0, 200), pnl, round((pnl / t.cost_sol) * 100, 2), exitSol, id);
    this.db.prepare('UPDATE pulse_paper_account SET cash_sol = cash_sol + ? WHERE id = 1').run(restSol);
    return this.trade(id);
  }

  /** A fresh account; the old trades stay in the journal (they are still lessons). */
  reset(startSol: number): PaperAccount {
    const open = (this.db.prepare("SELECT COUNT(*) AS n FROM pulse_paper_trades WHERE status = 'open'").get() as { n: number }).n;
    if (open) throw new DeskError('VALIDATION', 'сначала закрой открытые позиции');
    this.account();
    this.db.prepare('UPDATE pulse_paper_account SET start_sol = ?, cash_sol = ?, created_at = ?, reset_count = reset_count + 1 WHERE id = 1').run(startSol, startSol, this.now());
    return this.account();
  }

  private row(id: number): TradeRow {
    const r = this.db.prepare('SELECT * FROM pulse_paper_trades WHERE id = ?').get(id) as TradeRow | undefined;
    if (!r) throw new DeskError('NOT_FOUND', 'нет такой сделки');
    return r;
  }

  private toTrade(r: TradeRow): PaperTrade {
    return {
      id: r.id,
      tokenId: r.token_id,
      mint: r.mint,
      symbol: r.symbol,
      stage: r.stage,
      openedBy: r.opened_by,
      reason: r.reason,
      scoreAtEntry: r.score_at_entry,
      mcapAtEntry: r.mcap_at_entry,
      fearGreed: r.fear_greed,
      openedAt: r.opened_at,
      costSol: r.cost_sol,
      sizeSol: r.size_sol,
      impactPct: r.impact_pct,
      takeProfitPct: r.take_profit_pct,
      stopLossPct: r.stop_loss_pct,
      status: r.status,
      // an open trade is worth what is still held plus the half it sold (closed: value_sol is already the whole exit)
      valueSol: r.value_sol === null ? null : r.status === 'open' && r.half_sol ? round(r.value_sol + r.half_sol) : r.value_sol,
      halfSol: r.half_sol ?? null,
      markedAt: r.marked_at,
      bestPct: r.best_pct,
      worstPct: r.worst_pct,
      noRoute: r.no_route,
      closedAt: r.closed_at,
      exitSol: r.exit_sol,
      exitReason: r.exit_reason,
      pnlSol: r.pnl_sol,
      pnlPct: r.pnl_pct,
    };
  }

  trade(id: number): PaperTrade {
    return this.toTrade(this.row(id));
  }

  board(): PaperBoard {
    const account = this.account();
    const open = (this.db.prepare("SELECT * FROM pulse_paper_trades WHERE status = 'open' ORDER BY opened_at DESC").all() as TradeRow[]).map((r) => this.toTrade(r));
    const closedAll = (this.db.prepare("SELECT * FROM pulse_paper_trades WHERE status = 'closed' AND closed_at >= ? ORDER BY closed_at ASC").all(account.createdAt) as TradeRow[]).map((r) =>
      this.toTrade(r),
    );
    // the half an open trade sold is in the cash already: its worth counts once
    const equitySol = round(account.cashSol + open.reduce((s, t) => s + (t.valueSol ?? t.costSol) - (t.halfSol ?? 0), 0));
    return {
      account,
      equitySol,
      open,
      closed: closedAll.slice().reverse().slice(0, 100),
      stats: statsOf(closedAll, account.startSol),
      curve: curveOf(closedAll, account.startSol),
    };
  }
}

/** Numbers of a closed journal, computed only from what really happened in it. */
export function statsOf(closed: Pick<PaperTrade, 'pnlSol' | 'pnlPct' | 'exitReason' | 'closedAt'>[], startSol: number): PaperStats {
  const wins = closed.filter((t) => (t.pnlSol ?? 0) > 0);
  const losses = closed.filter((t) => (t.pnlSol ?? 0) <= 0);
  const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null);
  const grossWin = wins.reduce((s, t) => s + (t.pnlSol ?? 0), 0);
  const grossLoss = -losses.reduce((s, t) => s + (t.pnlSol ?? 0), 0);
  let equity = startSol,
    peak = startSol,
    dd = 0,
    worst: { sol: number; pct: number } | null = null;
  for (const t of closed) {
    const p = t.pnlSol ?? 0;
    if (p < 0 && (!worst || p < worst.sol)) worst = { sol: p, pct: equity > 0 ? (-p / equity) * 100 : 100 };
    equity += p;
    peak = Math.max(peak, equity);
    dd = Math.max(dd, peak > 0 ? ((peak - equity) / peak) * 100 : 0);
  }
  const avgSol = (xs: number[]) => (xs.length ? round(xs.reduce((s, x) => s + x, 0) / xs.length, 4) : null);
  const avgWinSol = avgSol(wins.map((t) => t.pnlSol ?? 0));
  const avgLossSol = avgSol(losses.map((t) => t.pnlSol ?? 0));
  const payoff = avgWinSol !== null && avgLossSol !== null && avgLossSol < 0 ? Math.round((avgWinSol / -avgLossSol) * 1000) / 1000 : null;
  return {
    closed: closed.length,
    wins: wins.length,
    winRate: closed.length ? Math.round((wins.length / closed.length) * 1000) / 10 : null,
    pnlSol: round(closed.reduce((s, t) => s + (t.pnlSol ?? 0), 0)),
    avgWinPct: avg(wins.map((t) => t.pnlPct ?? 0)),
    avgLossPct: avg(losses.map((t) => t.pnlPct ?? 0)),
    profitFactor: grossLoss > 0 ? Math.round((grossWin / grossLoss) * 100) / 100 : wins.length ? null : null,
    maxDrawdownPct: Math.round(dd * 10) / 10,
    deadCoins: closed.filter((t) => (t.exitReason ?? '').startsWith('не продаётся')).length,
    avgWinSol,
    avgLossSol,
    expectancySol: closed.length ? round(closed.reduce((s, t) => s + (t.pnlSol ?? 0), 0) / closed.length, 4) : null,
    payoff,
    breakEvenWinRate: payoff !== null ? Math.round((100 / (1 + payoff)) * 10) / 10 : null,
    worstSol: worst ? round(worst.sol, 4) : null,
    worstPctOfEquity: worst ? Math.round(worst.pct * 10) / 10 : null,
  };
}

function curveOf(closed: Pick<PaperTrade, 'pnlSol' | 'closedAt'>[], startSol: number): { at: string; equitySol: number }[] {
  let equity = startSol;
  return closed.map((t) => {
    equity += t.pnlSol ?? 0;
    return { at: t.closedAt ?? '', equitySol: round(equity) };
  });
}
