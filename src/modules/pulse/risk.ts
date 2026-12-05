import type { Db } from '@main/db/connection';

/**
 * Money management (28.11, Lelouch: «нужно меньше проигрывать — не в процентах, а по объёму: если одна ставка на весь
 * баланс, 99 выигрышей по 1 SOL её не перекроют»). A position's size comes from what the account can afford to lose on
 * it, never from how sure anyone feels:
 *  - a memecoin can go to zero within a block (rug), so the whole position is at risk: one coin at most 2% of the account;
 *  - the planned loss at the stop (the stop plus the friction of getting in and out) at most 1% of the account;
 *  - all open positions together at most 10%: if every one of them rugs at once, the account loses 10%, not itself;
 *  - a day that lost 3% of the account stops new entries until the next day.
 * The numbers are the code's, not the model's: an agent asks, the code decides how much.
 */
export interface RiskRules {
  /** one coin at most this share of the account (a rug takes all of it), % */
  maxPositionPct: number;
  /** loss at the stop, friction included, at most this share of the account, % */
  maxStopLossPct: number;
  /** all open positions at cost, at most this share of the account, % */
  maxExposurePct: number;
  /** realised + open loss of the day at which new entries stop, % of the day's starting value */
  dailyStopPct: number;
  /** fee, haircut and impact of a buy and a sell together, as measured on thin coins (≈ 5–8%), % */
  roundTripPct: number;
}

export const RISK: RiskRules = { maxPositionPct: 2, maxStopLossPct: 1, maxExposurePct: 10, dailyStopPct: 3, roundTripPct: 8 };

/** The largest position the rules allow for this account and stop; with no stop the whole position counts as at risk. */
export function riskSize(equitySol: number, stopLossPct: number | null, r: RiskRules = RISK): number {
  if (equitySol <= 0) return 0;
  const byZero = (equitySol * r.maxPositionPct) / 100;
  const atStop = Math.min(100, (stopLossPct ?? 100) + r.roundTripPct) / 100;
  const byStop = (equitySol * r.maxStopLossPct) / 100 / atStop;
  return Math.max(0, Math.min(byZero, byStop));
}

/** Local midnight of the clock's day, as ISO: the paper day starts there. */
export function dayStart(now: Date): string {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/** The day's result in SOL: closed trades since midnight plus how the positions opened since are doing now. */
export function dayPnl(db: Db, sinceIso: string): number {
  const closed = db.prepare("SELECT COALESCE(SUM(pnl_sol), 0) AS s FROM pulse_paper_trades WHERE status = 'closed' AND closed_at >= ?").get(sinceIso) as { s: number };
  // an open trade that sold its half is worth what it holds plus that half (05.12)
  const open = db
    .prepare("SELECT COALESCE(SUM(COALESCE(value_sol, cost_sol) + COALESCE(half_sol, 0) - cost_sol), 0) AS s FROM pulse_paper_trades WHERE status = 'open'")
    .get() as { s: number };
  return closed.s + open.s;
}

export interface RiskState {
  equitySol: number;
  /** cost of the positions open now */
  openCostSol: number;
  /** today's result so far */
  dayPnlSol: number;
}

export interface RiskVerdict {
  /** the size the rules allow (≤ asked); 0 = no entry */
  sizeSol: number;
  /** why it was cut or refused, for the log; null when the ask fit */
  why: string | null;
}

/** What the rules make of an asked size: cut to the limits, or refused when the day is stopped or no room is left. */
export function applyRisk(asked: number, stopLossPct: number | null, s: RiskState, minSizeSol: number, r: RiskRules = RISK): RiskVerdict {
  const dayStartEquity = s.equitySol - s.dayPnlSol;
  if (dayStartEquity > 0 && s.dayPnlSol <= (-dayStartEquity * r.dailyStopPct) / 100) {
    return { sizeSol: 0, why: `дневной стоп: за сегодня ${s.dayPnlSol.toFixed(3)} SOL (−${r.dailyStopPct}% счёта), новых входов до завтра нет` };
  }
  const room = Math.max(0, (s.equitySol * r.maxExposurePct) / 100 - s.openCostSol);
  const cap = Math.min(riskSize(s.equitySol, stopLossPct, r), room);
  const size = Math.min(asked, cap);
  if (size < minSizeSol) {
    return {
      sizeSol: 0,
      why: room < minSizeSol ? `в позициях уже ${s.openCostSol.toFixed(3)} SOL — это предел ${r.maxExposurePct}% счёта` : `по правилам риска можно только ${cap.toFixed(3)} SOL — меньше минимума ${minSizeSol}`,
    };
  }
  if (size < asked - 1e-9) {
    const why = size === room && room < riskSize(s.equitySol, stopLossPct, r) ? `урезано до ${size.toFixed(3)} SOL: предел ${r.maxExposurePct}% счёта во всех позициях` : `урезано до ${size.toFixed(3)} SOL: монета ≤ ${r.maxPositionPct}% счёта, потеря на стопе ≤ ${r.maxStopLossPct}%`;
    return { sizeSol: size, why };
  }
  return { sizeSol: size, why: null };
}
