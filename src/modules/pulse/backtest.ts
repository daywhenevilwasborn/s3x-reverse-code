import { inSession, loadSolSeries, solFits, solTrendAt, type SolWay } from './regime';
import type { Db } from '@main/db/connection';
import { HARD_FLAGS, type RuleResult } from './checklist';
import { statsOf, type PaperStats } from './paper';
import { applyRisk, RISK, type RiskRules } from './risk';
import type { Candle } from './sources';

/**
 * The replay. The paper trader makes a couple
 * of trades in three hours; at that pace a strategy needs months to say anything. Here every coin whose price story was
 * kept is a test case, and each strategy is played over all of them at once:
 *  - the entry is decided only by what was known at that moment (the first safety check, the candles so far);
 *  - the fill is the next candle's open; the exit is a take-profit, a stop (a crash candle fills at its low, as a rug
 *    does), the holding time, or the end of trading (a coin nobody trades any more sells for half its last price);
 *  - every trade pays the paper account's fee, haircut, priority fee and a price impact from the pool's liquidity;
 *  - all trades run on one account, in time order, under the same risk rules as the agents (risk.ts) — so the verdict is
 *    in SOL: what an average trade brings and what the worst one takes, not how many were green.
 * A «random entry» runs beside them with the same exits: a rule that does not beat it is not a rule.
 */
const STEP_MS = 5 * 60_000;
const MAX_OPEN = 6;
const MIN_SIZE = 0.05;

export interface Strategy {
  id: string;
  name: string;
  about: string;
  entry: {
    /** the first safety check must exist and pass */
    check?: { minScore: number; noHardFlags: boolean };
    /** age window of the coin at the decision, minutes */
    minAgeMin: number;
    maxAgeMin: number;
    /** traded volume over the last hour, USD */
    minVolUsd1h?: number;
    /** price change over the last `min` minutes within [fromPct, toPct] */
    move?: { min: number; fromPct: number; toPct: number };
    /** market cap window, USD */
    mcap?: { from: number; to: number };
    /**
     * the pool's liquidity at the decision, USD (in 1 933 learning trades the liquidity at entry told winners
     * from losers more than anything — under $10k −20 % on average, $25–50k +16 %, $50–100k +40 %)
     */
    liq?: { from: number; to: number };
    /**
     * anti-rug (a dev share of 0 % is no guarantee; look at how much the top 10 hold): the
     * first safety check's top-10 share at most this, and if asked the insiders' share and the linked wallets too
     */
    guard?: { top10Max: number; insidersMax?: number; linkedMax?: number };
    /**
     * the holders are not smeared: in 855 coins of the learning trades the ones that looked safest were drained
     * most often — 85+ points of the check 18 %, 70–84 points 31 %, under 50 points 8 %; top 10 under 15 % 21–37 %, from 30 %
     * 10 %. A scam spreads its supply to pass the checkers. The top-10 share at least `top10Min`, the check's score at
     * most `scoreMax` (an unknown value does not pass). A gene, not a rule: the history, which now sees the drains, decides
     */
    crowd?: { top10Min?: number; scoreMax?: number };
    /** the price is this far below the highest price of the coin so far, % (buying the dip after the first pump) */
    dip?: { fromPct: number; toPct: number };
    /**
     * «the second wave» (wait until retail interest is gone and only the holders are left): the coin fell at least `ddMin`% from its peak, and over the last `min` minutes its
     * price stayed within `rangePct`% (high over low) — the dump is over, the coin still trades, nobody chases it
     */
    base?: { min: number; rangePct: number; ddMin: number };
    /**
     * the volume traded since the launch at least this, USD (Axiom filters of a trader: «global fees paid ≥ 1.5 SOL
     * filters out 99% of the rug coins»). The fees every trader paid grow with the volume (~1% of it on the launchpads), so
     * the volume since the launch is the free, honest stand-in for them
     */
    cumVolUsd?: number;
    /**
     * the developer's past is not a red flag: no rug before, not a serial launcher. Read from the first check, so
     * the entry waits for it; a check without the rule (an older check, or no developer named) passes
     */
    devClean?: boolean;
    /** only while this part of the world is awake (UTC hours [fromH, toH), wrapping past midnight) — regime.ts */
    session?: { fromH: number; toH: number };
    /** only while SOL went this way over the last hours — regime.ts */
    sol?: SolWay;
    /** a baseline: a random moment among those that pass the rest */
    random?: boolean;
  };
  tp: number;
  /** 100 = no stop */
  sl: number;
  holdMin: number;
  /** a trailing stop: once the price was `trailArm`% up, sell when it falls `trail`% from its best (lets a winner run) */
  trail?: number;
  trailArm?: number;
  /**
   * sell half once the price is `half`% up, and from then the stop of the other half is the entry price (the same
   * trader: «вторая часть продалась после миграции» — the body back first, the rest runs for free)
   */
  half?: number;
  baseline?: boolean;
  /** one of the generated variants of a family (VARIANTS), not a hand-written strategy */
  variant?: boolean;
}

export const STRATEGIES: Strategy[] = [
  {
    id: 'checklist',
    name: 'Чек-лист Axiom',
    about: 'Первая проверка ≥ 70, без красных флагов (топ-10, топ-2, разработчик, связанные, права), объём за час ≥ $2k. Тейк +100%, стоп −40%, держать до 6 ч — как сейчас у Трейдера.',
    entry: { check: { minScore: 70, noHardFlags: true }, minAgeMin: 5, maxAgeMin: 360, minVolUsd1h: 2_000 },
    tp: 100,
    sl: 40,
    holdMin: 360,
  },
  {
    id: 'checklist-tight',
    name: 'Чек-лист, короткий стоп',
    about: 'Тот же вход, но тейк +50%, стоп −20%, держать до 2 ч: меньше потеря на сделке — больше размер.',
    entry: { check: { minScore: 70, noHardFlags: true }, minAgeMin: 5, maxAgeMin: 360, minVolUsd1h: 2_000 },
    tp: 50,
    sl: 20,
    holdMin: 120,
  },
  {
    id: 'checklist-momentum',
    name: 'Чек-лист + импульс',
    about: 'Проверка ≥ 70 без флагов, и цена за 15 мин +10…+80% при объёме за час ≥ $5k. Тейк +80%, стоп −30%, до 4 ч.',
    entry: { check: { minScore: 70, noHardFlags: true }, minAgeMin: 5, maxAgeMin: 360, minVolUsd1h: 5_000, move: { min: 15, fromPct: 10, toPct: 80 } },
    tp: 80,
    sl: 30,
    holdMin: 240,
  },
  {
    id: 'early-momentum',
    name: 'Ранний импульс',
    about: 'Без проверки: монете 10–60 мин, за 15 мин +30…+150%, объём за час ≥ $5k. Тейк +60%, стоп −25%, до 2 ч.',
    entry: { minAgeMin: 10, maxAgeMin: 60, minVolUsd1h: 5_000, move: { min: 15, fromPct: 30, toPct: 150 } },
    tp: 60,
    sl: 25,
    holdMin: 120,
  },
  {
    id: 'final-stretch',
    name: 'Финишная прямая',
    about: 'Капитализация $30–60k (конец кривой запуска), объём за час ≥ $5k. Тейк +80%, стоп −30%, до 4 ч.',
    entry: { minAgeMin: 5, maxAgeMin: 720, minVolUsd1h: 5_000, mcap: { from: 30_000, to: 60_000 } },
    tp: 80,
    sl: 30,
    holdMin: 240,
  },
  {
    id: 'random',
    name: 'Случайный вход (эталон)',
    about: 'Случайный момент в первые 6 ч при объёме за час ≥ $2k, выходы как у «Чек-листа». Если правило не лучше этого — оно шум.',
    entry: { minAgeMin: 5, maxAgeMin: 360, minVolUsd1h: 2_000, random: true },
    tp: 100,
    sl: 40,
    holdMin: 360,
    baseline: true,
  },
  {
    id: 'hold',
    name: 'Купил и держи 6 ч (эталон)',
    about: 'Вход на 15-й минуте при объёме ≥ $2k, без тейка и стопа, выход через 6 ч: как в среднем ведёт себя рынок новых монет.',
    entry: { minAgeMin: 15, maxAgeMin: 20, minVolUsd1h: 2_000 },
    tp: 100_000,
    sl: 100,
    holdMin: 360,
    baseline: true,
  },
];

/**
 * Many versions of the ideas at once: the same history answers for
 * every combination of move, take and stop. Many tries also find luck, so a variant counts only when it holds on the
 * newest coins it was not chosen on (see verdictOf).
 */
export const VARIANTS: Strategy[] = (() => {
  const out: Strategy[] = [];
  for (const from of [15, 30, 60])
    for (const tp of [40, 80, 150])
      for (const sl of [15, 30])
        out.push({
          id: `em-m${from}-tp${tp}-sl${sl}`,
          name: `Импульс +${from}% · тейк +${tp}% · стоп −${sl}%`,
          about: `Монете 10–90 мин, за 15 мин +${from}…+${from * 5}%, объём за час ≥ $5k. Тейк +${tp}%, стоп −${sl}%, до 2 ч.`,
          entry: { minAgeMin: 10, maxAgeMin: 90, minVolUsd1h: 5_000, move: { min: 15, fromPct: from, toPct: from * 5 } },
          tp,
          sl,
          holdMin: 120,
          variant: true,
        });
  for (const tp of [50, 100])
    for (const sl of [20, 35])
      out.push({
        id: `ck-tp${tp}-sl${sl}`,
        name: `Чек-лист ≥ 80 · тейк +${tp}% · стоп −${sl}%`,
        about: `Первая проверка ≥ 80 без красных флагов, объём за час ≥ $5k. Тейк +${tp}%, стоп −${sl}%, до 3 ч.`,
        entry: { check: { minScore: 80, noHardFlags: true }, minAgeMin: 5, maxAgeMin: 360, minVolUsd1h: 5_000 },
        tp,
        sl,
        holdMin: 180,
        variant: true,
      });
  return out;
})();

/** When a strategy may trade the demo account: proven on enough coins, on the old ones and on the newest ones, better than chance. */
export const ADMIT = { minSignals: 40, minTestSignals: 12, testShare: 0.3, overRandomPct: 3 };

export interface Verdict {
  ok: boolean;
  text: string;
  /** the older 70% of the coins (where a variant is chosen) and the newest 30% (where it must hold) */
  trainN: number;
  trainMeanPct: number | null;
  testN: number;
  testMeanPct: number | null;
}

export interface Friction {
  feePct: number;
  haircutPct: number;
  prioritySol: number;
}

export interface Story {
  id: number;
  symbol: string;
  born: number;
  /** the candles cover the coin's life up to this moment */
  coversTo: number;
  candles: Candle[];
  supply: number | null;
  /** the first check and the later ones, oldest first */
  checks: { at: number; score: number | null; rules: RuleResult[]; rugged: boolean }[];
  /** liquidity (USD) at a moment for the costs: the last one known, else a flat estimate */
  liqAt: (t: number) => number;
  /**
   * liquidity (USD) known at a moment for the entry filters: NaN when nothing was known yet — the learning trades read
   * an unknown pool as 0 and do not enter (live.ts), so the history must not let a flat estimate pass a window.
   * Absent = liqAt (tests).
   */
  liqSeen?: (t: number) => number;
  /** SOL's change over the hours before a moment, % (regime.ts); absent = unknown */
  solTrend?: (t: number) => number | null;
  /**
   * the pool was drained (fate.ts): a position still open when the trading stopped sells for nothing — no route,
   * as the demo account found on 27 of its 63 trades. Absent = the fate is not known yet (or the pool lives)
   */
  pulled?: boolean;
  /** the pool's fate was asked (fate.ts), alive or drained: a position that outlived the trading has a known end */
  fateKnown?: boolean;
  /** the pool's liquidity was read when the coin was found (pulse_tokens.liq0, from 23.12): the entry filters see what a
   *  live trade saw, not a blank */
  launchLiq?: boolean;
}

export interface StrategyResult {
  id: string;
  name: string;
  about: string;
  tp: number;
  sl: number;
  holdMin: number;
  baseline: boolean;
  /** coins where the entry fired */
  signals: number;
  /** taken on the account (the rest were refused by the risk rules or the cash) */
  trades: number;
  skipped: number;
  stats: PaperStats;
  endEquity: number;
  exits: Record<string, number>;
  /** every signal at one fixed size, without the account: the idea itself, net of costs, % per trade */
  flat: { n: number; meanPct: number | null; medianPct: number | null; winRate: number | null };
  variant?: boolean;
  verdict?: Verdict;
}

export interface GlobalRow {
  label: string;
  n: number;
  /** reached ×2 of the first price at some point of the covered time, % of coins */
  doubledPct: number | null;
  x5Pct: number | null;
  /** last price ≤ 10% of the first, % of coins */
  diedPct: number | null;
  /** median of the best multiple and of the last one */
  medianMax: number | null;
  medianLast: number | null;
}

export interface GlobalReport {
  n: number;
  medianCoverH: number | null;
  medianPeakMin: number | null;
  all: GlobalRow;
  byScore: GlobalRow[];
  byDexPaid: GlobalRow[];
  byHour: GlobalRow[];
  byMigrated: GlobalRow[];
}

export interface BacktestReport {
  at: string;
  tokens: number;
  from: string | null;
  to: string | null;
  solUsd: number;
  startSol: number;
  risk: RiskRules;
  strategies: StrategyResult[];
  /** the generated variants, best on the newest coins first */
  variants?: StrategyResult[];
  global: GlobalReport;
}

// ── the parts ───────────────────────────────────────────────────────────────

export function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const hash = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const r2 = (n: number | null, d = 2): number | null => (n === null ? null : Math.round(n * 10 ** d) / 10 ** d);

function vol1h(cs: Candle[], k: number): number {
  const from = cs[k]!.t + STEP_MS - 3_600_000;
  let v = 0;
  for (let j = k; j >= 0 && cs[j]!.t >= from; j--) v += cs[j]!.v;
  return v;
}

/** the last close at or before `t`; the first open when `t` is before the first candle */
function priceAt(cs: Candle[], t: number): number {
  let p = cs[0]!.o;
  for (const c of cs) {
    if (c.t + STEP_MS > t) break;
    p = c.c;
  }
  return p;
}

/** Whether a coin's safety check passes the anti-rug guard (an unknown value does not pass). */
export function guardHolds(g: NonNullable<Strategy['entry']['guard']>, rules: { id: string; value: number | null }[] | null): boolean {
  if (!rules) return false;
  const v = (id: string) => rules.find((r) => r.id === id)?.value ?? null;
  const top10 = v('top10');
  if (top10 === null || top10 > g.top10Max) return false;
  if (g.insidersMax !== undefined) {
    const ins = v('insiders');
    if (ins === null || ins > g.insidersMax) return false;
  }
  if (g.linkedMax !== undefined) {
    const l = v('linked');
    if (l === null || l > g.linkedMax) return false;
  }
  return true;
}

/** Whether the holders are not smeared (Strategy.entry.crowd); an unknown value does not pass. */
export function crowdHolds(c: NonNullable<Strategy['entry']['crowd']>, check: { score: number | null; rules: { id: string; value: number | null }[] } | null): boolean {
  if (!check) return false;
  if (c.top10Min !== undefined) {
    const top10 = check.rules.find((r) => r.id === 'top10')?.value ?? null;
    if (top10 === null || top10 < c.top10Min) return false;
  }
  if (c.scoreMax !== undefined && (check.score === null || check.score > c.scoreMax)) return false;
  return true;
}

/**
 * «The second wave» on the candles up to `k`: far enough below the peak, and the last `min` minutes quiet — at least
 * three candles in the window (a coin nobody trades has no base, only silence), their highs and lows within `rangePct`%.
 */
export function baseHolds(b: NonNullable<Strategy['entry']['base']>, cs: Candle[], k: number, peak: number): boolean {
  const c = cs[k]!;
  if (!(peak > 0) || (1 - c.c / peak) * 100 < b.ddMin) return false;
  const from = c.t + STEP_MS - b.min * 60_000;
  let hi = 0,
    lo = Infinity,
    n = 0;
  for (let j = k; j >= 0 && cs[j]!.t >= from; j--) {
    hi = Math.max(hi, cs[j]!.h);
    lo = Math.min(lo, cs[j]!.l);
    n++;
  }
  return n >= 3 && lo > 0 && (hi / lo - 1) * 100 <= b.rangePct;
}

/** The candle whose close decides the entry, or null when the strategy never enters this coin. */
export function signalOf(s: Strategy, st: Story, rnd: () => number = Math.random): number | null {
  const e = s.entry;
  const cs = st.candles;
  const first = st.checks[0];
  if (e.check) {
    if (!first || first.rugged || (first.score ?? 0) < e.check.minScore) return null;
    if (e.check.noHardFlags && first.rules.some((r) => r.state === 'bad' && HARD_FLAGS.has(r.id))) return null;
  }
  if (e.mcap && !st.supply) return null;
  if (e.guard && !guardHolds(e.guard, first?.rules ?? null)) return null;
  if (e.crowd && !crowdHolds(e.crowd, first ? { score: first.score, rules: first.rules } : null)) return null;
  if (e.devClean && (!first || first.rules.some((r) => r.id === 'devHistory' && r.state === 'bad'))) return null;
  const ok: number[] = [];
  let peak = 0;
  // the volume since the launch, up to and with this candle (the history begins at the launch: born = the first candle)
  let cum = 0;
  for (let k = 0; k < cs.length - 1; k++) {
    peak = Math.max(peak, cs[k]!.h);
    cum += cs[k]!.v;
    const close = cs[k]!.t + STEP_MS;
    const age = (close - st.born) / 60_000;
    if (age < e.minAgeMin) continue;
    if (age > e.maxAgeMin) break;
    // a filter that reads the check (the score, the holders, the dev) waits for it: 23.12, the holders' filters read a
    // check made after the entry (at minute 4…40 for an entry at minute 2) — a look into the future, and the coins that
    // grew got checked, the ones that died in minutes often never did. The check may come inside the fill candle: a live
    // trade buys a moment after it (minute 4–5), and a pool drained in those minutes must cost the history as much —
    // waiting for the candle after let the simulator skip 162 such coins the learning trades lost 68 % on
    if ((e.check || e.devClean || e.guard || e.crowd) && close + STEP_MS <= first!.at) continue;
    // the fill is the next candle; a long silence in between makes the signal stale
    if (cs[k + 1]!.t - close > 30 * 60_000) continue;
    if (e.minVolUsd1h && vol1h(cs, k) < e.minVolUsd1h) continue;
    if (e.move) {
      const ref = priceAt(cs, close - e.move.min * 60_000);
      const chg = (cs[k]!.c / ref - 1) * 100;
      if (chg < e.move.fromPct || chg > e.move.toPct) continue;
    }
    if (e.mcap) {
      const m = cs[k]!.c * st.supply!;
      if (m < e.mcap.from || m > e.mcap.to) continue;
    }
    if (e.dip) {
      const dd = (1 - cs[k]!.c / peak) * 100;
      if (dd < e.dip.fromPct || dd > e.dip.toPct) continue;
    }
    if (e.cumVolUsd && cum < e.cumVolUsd) continue;
    if (e.base && !baseHolds(e.base, cs, k, peak)) continue;
    if (e.session && !inSession(close, e.session)) continue;
    if (e.sol && !solFits(e.sol, st.solTrend?.(close) ?? null)) continue;
    if (e.liq) {
      const l = (st.liqSeen ?? st.liqAt)(close);
      if (!(l >= e.liq.from && l <= e.liq.to)) continue;
    }
    if (!e.random) return k;
    ok.push(k);
  }
  return e.random && ok.length ? ok[Math.floor(rnd() * ok.length)]! : null;
}

/** How a position opened at the open of candle `f` ends: when, at what multiple of the entry price, and why. */
export function exitOf(s: Strategy, st: Story, f: number): { t: number; mult: number; reason: string } {
  const cs = st.candles;
  const entry = cs[f]!.o;
  const target = entry * (1 + s.tp / 100);
  const halfAt = s.half ? entry * (1 + s.half / 100) : 0;
  const until = cs[f]!.t + s.holdMin * 60_000;
  let best = entry;
  // the half sold at `halfMult` of the entry price, if it was; the rest ends below
  let halfMult: number | null = null;
  const done = (t: number, mult: number, reason: string) =>
    halfMult === null ? { t, mult, reason } : { t, mult: 0.5 * halfMult + 0.5 * mult, reason: `½ на +${s.half}% · ${reason}` };
  for (let j = f; j < cs.length; j++) {
    const c = cs[j]!;
    if (c.t >= until) return done(c.t, c.o / entry, 'время');
    // after the half, the rest's stop is the entry: the body is back, the rest may not turn into a loss
    const stop = halfMult !== null ? Math.max(entry, entry * (1 - s.sl / 100)) : s.sl < 100 ? entry * (1 - s.sl / 100) : 0;
    // the trailing stop follows the best price seen before this candle (inside one candle the order is unknown)
    const trailing = s.trail && best >= entry * (1 + (s.trailArm ?? 0) / 100) ? best * (1 - s.trail / 100) : 0;
    const floor = Math.max(stop, trailing);
    // the stop first: inside one candle we cannot know the order, so assume the worse
    if (floor > 0 && c.l <= floor) {
      const level = Math.min(c.o, floor);
      // a crash candle (a rug, a dump through the stop) fills near its low, not at the stop
      if (c.l < 0.3 * level) return done(c.t + STEP_MS / 2, c.l / entry, 'обвал');
      return done(c.t + STEP_MS / 2, level / entry, trailing > 0 && trailing >= stop ? 'трейлинг' : halfMult !== null ? 'безубыток' : 'стоп');
    }
    // the half before the take when both are in one candle: the half's level is the lower one
    if (halfAt && halfMult === null && c.h >= halfAt && halfAt < target) halfMult = Math.max(c.o, halfAt) / entry;
    if (c.h >= target) return done(c.t + STEP_MS / 2, Math.max(c.o, target) / entry, 'тейк');
    best = Math.max(best, c.h);
  }
  const last = cs[cs.length - 1]!;
  // the trading stopped with the position open, and the pool is drained: nothing to sell into
  if (st.pulled) return done(Math.min(until, last.t + STEP_MS), 0, 'слив пула');
  if (until <= st.coversTo) {
    // the time ran out after the last trade: if nobody traded for the last hour, the coin is barely sellable
    if (last.t + STEP_MS < until - 60 * 60_000) return done(until, (last.c / entry) * 0.5, 'торги затихли');
    return done(until, last.c / entry, 'время');
  }
  return done(last.t + STEP_MS, last.c / entry, 'конец данных');
}

/** Net result in SOL of a position of `size` SOL that ended at `mult` of its entry price. */
export function netPnl(size: number, mult: number, liqUsd: number, solUsd: number, fr: Friction): number {
  const usd = size * solUsd;
  const impIn = Math.min(0.3, (2 * usd) / Math.max(1_000, liqUsd));
  const impOut = Math.min(0.5, (2 * usd * mult) / Math.max(500, liqUsd * Math.min(1, mult)));
  const k = (1 - fr.feePct / 100) * (1 - fr.haircutPct / 100);
  const value = Math.max(0, size * k * (1 - impIn) * mult * k * (1 - impOut) - fr.prioritySol);
  return value - (size + fr.prioritySol);
}

interface Cand {
  entryT: number;
  exitT: number;
  mult: number;
  reason: string;
  liq: number;
}

/** One strategy over all the stories, on one account under the risk rules. */
/** Every signal of a strategy at one fixed size, net of costs: % per trade. */
export function flatPcts(s: Strategy, stories: Story[], solUsd: number, fr: Friction): number[] {
  const out: number[] = [];
  for (const st of stories) {
    if (st.candles.length < 2) continue;
    const k = signalOf(s, st, mulberry32(hash(s.id) ^ st.id));
    if (k === null) continue;
    const f = k + 1;
    const x = exitOf(s, st, f);
    out.push((netPnl(0.2, x.mult, st.liqAt(st.candles[f]!.t), solUsd, fr) / (0.2 + fr.prioritySol)) * 100);
  }
  return out;
}

/**
 * The forward test on every new coin (23.12): a strategy's trades on the coins launched after `from` (ms), net of costs
 * like flatPcts. The learning trades catch only the coins REVERSE watched live at the minute of the signal — about one in
 * thirty of the week's launches; the simulator gives the same result on the same coin (median gap −0.2 %), so the rest
 * may speak too — on the coins whose liquidity was read when found (23.12 bench: of 4 534 learning trades the simulator
 * skipped 2 640 for want of an early liquidity, and those lost 23.5 % against 11.7 % on the ones it saw; with the launch
 * liquidity it takes all of them). A trade counts only when its end is known: the candles reach it, or the trading
 * stopped and the pool's fate was asked (a drained pool sells for nothing, a live one at its last price).
 * `stories` sorted by launch.
 */
export function forwardTrades(s: Strategy, stories: Story[], from: number, solUsd: number, fr: Friction): { id: number; pct: number; reason: string }[] {
  const out: { id: number; pct: number; reason: string }[] = [];
  let lo = 0,
    hi = stories.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (stories[m]!.born < from) lo = m + 1;
    else hi = m;
  }
  for (let i = lo; i < stories.length; i++) {
    const st = stories[i]!;
    if (st.candles.length < 2 || !st.launchLiq) continue;
    const k = signalOf(s, st, mulberry32(hash(s.id) ^ st.id));
    if (k === null) continue;
    const f = k + 1;
    const x = exitOf(s, st, f);
    if (x.reason.includes('конец данных')) continue;
    if (!st.fateKnown && !st.pulled) {
      let traded = st.candles.length - 1;
      while (traded > 0 && st.candles[traded]!.v === 0) traded--;
      if (x.t >= st.candles[traded]!.t + STEP_MS) continue;
    }
    out.push({ id: st.id, pct: (netPnl(0.2, x.mult, st.liqAt(st.candles[f]!.t), solUsd, fr) / (0.2 + fr.prioritySol)) * 100, reason: x.reason });
  }
  return out;
}
const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** The verdict on one strategy: old coins, newest coins, chance, and the account. */
export function verdictOf(r: StrategyResult, train: number[], test: number[], randomTrainMean: number | null): Verdict {
  const trainMeanPct = r2(mean(train), 1);
  const testMeanPct = r2(mean(test), 1);
  const base = { trainN: train.length, trainMeanPct, testN: test.length, testMeanPct };
  const no = (text: string): Verdict => ({ ok: false, text, ...base });
  if (r.baseline) return no('эталон');
  if (r.signals < ADMIT.minSignals || test.length < ADMIT.minTestSignals) return no(`мало данных: ${r.signals} из ${ADMIT.minSignals} сигналов, на свежих ${test.length} из ${ADMIT.minTestSignals}`);
  if ((trainMeanPct ?? -1) <= 0) return no('в минус на истории');
  if (randomTrainMean !== null && trainMeanPct! < randomTrainMean + ADMIT.overRandomPct) return no('не лучше случайного входа');
  if ((testMeanPct ?? -1) <= 0) return no('не подтвердилась на свежих монетах');
  if ((r.stats.expectancySol ?? -1) <= 0) return no('на счёте с правилами риска в минус');
  return { ok: true, text: 'прошла историю', ...base };
}

/** The strategies allowed to trade the demo account now, best on the newest coins first. */
export function admitted(r: BacktestReport | null): StrategyResult[] {
  if (!r) return [];
  return [...r.strategies, ...(r.variants ?? [])].filter((s) => s.verdict?.ok).sort((a, b) => (b.verdict!.testMeanPct ?? 0) - (a.verdict!.testMeanPct ?? 0));
}
export const strategyById = (id: string): Strategy | undefined => [...STRATEGIES, ...VARIANTS].find((s) => s.id === id);

export function playStrategy(s: Strategy, stories: Story[], o: { startSol: number; solUsd: number; fr: Friction; risk?: RiskRules }): StrategyResult {
  const risk = o.risk ?? RISK;
  const cands: Cand[] = [];
  for (const st of stories) {
    if (st.candles.length < 2) continue;
    const k = signalOf(s, st, mulberry32(hash(s.id) ^ st.id));
    if (k === null) continue;
    const f = k + 1;
    const x = exitOf(s, st, f);
    cands.push({ entryT: st.candles[f]!.t, exitT: Math.max(x.t, st.candles[f]!.t + 1), mult: x.mult, reason: x.reason, liq: st.liqAt(st.candles[f]!.t) });
  }
  cands.sort((a, b) => a.entryT - b.entryT);

  // the idea alone: every signal at a fixed 0.2 SOL, net of costs
  const flatPcts = cands.map((c) => (netPnl(0.2, c.mult, c.liq, o.solUsd, o.fr) / (0.2 + o.fr.prioritySol)) * 100);
  const flat = {
    n: flatPcts.length,
    meanPct: r2(flatPcts.length ? flatPcts.reduce((a, b) => a + b, 0) / flatPcts.length : null, 1),
    medianPct: r2(median(flatPcts), 1),
    winRate: flatPcts.length ? r2((flatPcts.filter((p) => p > 0).length / flatPcts.length) * 100, 1) : null,
  };

  // the account
  let cash = o.startSol;
  let skipped = 0;
  const open: (Cand & { cost: number; pnl: number })[] = [];
  const closed: (Cand & { cost: number; pnl: number })[] = [];
  const day = new Map<string, number>();
  const dayKey = (t: number) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  };
  const settle = (until: number) => {
    open.sort((a, b) => a.exitT - b.exitT);
    while (open.length && open[0]!.exitT <= until) {
      const p = open.shift()!;
      cash += p.cost + p.pnl;
      closed.push(p);
      day.set(dayKey(p.exitT), (day.get(dayKey(p.exitT)) ?? 0) + p.pnl);
    }
  };
  for (const c of cands) {
    settle(c.entryT);
    const openCost = open.reduce((a, p) => a + p.cost, 0);
    if (open.length >= MAX_OPEN) {
      skipped++;
      continue;
    }
    const v = applyRisk(Number.POSITIVE_INFINITY, s.sl >= 100 ? null : s.sl, { equitySol: cash + openCost, openCostSol: openCost, dayPnlSol: day.get(dayKey(c.entryT)) ?? 0 }, MIN_SIZE, risk);
    const size = Math.floor(v.sizeSol * 1000) / 1000;
    if (size < MIN_SIZE || size + o.fr.prioritySol > cash) {
      skipped++;
      continue;
    }
    const cost = size + o.fr.prioritySol;
    cash -= cost;
    open.push({ ...c, cost, pnl: netPnl(size, c.mult, c.liq, o.solUsd, o.fr) });
  }
  settle(Number.POSITIVE_INFINITY);
  const journal = closed.map((p) => ({ pnlSol: p.pnl, pnlPct: (p.pnl / p.cost) * 100, exitReason: p.reason, closedAt: new Date(p.exitT).toISOString() }));
  const exits: Record<string, number> = {};
  for (const p of closed) exits[p.reason] = (exits[p.reason] ?? 0) + 1;
  return {
    id: s.id,
    name: s.name,
    about: s.about,
    tp: s.tp,
    sl: s.sl,
    holdMin: s.holdMin,
    baseline: !!s.baseline,
    signals: cands.length,
    trades: closed.length,
    skipped,
    stats: statsOf(journal, o.startSol),
    endEquity: Math.round((o.startSol + closed.reduce((a, p) => a + p.pnl, 0)) * 10_000) / 10_000,
    exits,
    flat,
    ...(s.variant ? { variant: true } : {}),
  };
}

// ── the stories, from the database ──────────────────────────────────────────

interface CandleRow {
  token_id: number;
  symbol: string;
  born_at: string;
  covers_h: number;
  p0: number | null;
  supply: number | null;
  data: string;
  liquidity_usd: number | null;
  fate: string | null;
  rugged: number | null;
  liq0: number | null;
  first_seen_at: string;
}

/** Candles as stored: [minutes after born, open, high, low, close, volume USD], prices relative to p0. */
export function packCandles(cs: Candle[], born: number): { p0: number | null; data: string } {
  if (!cs.length) return { p0: null, data: '[]' };
  const p0 = cs[0]!.o;
  const q = (x: number) => Number((x / p0).toPrecision(5));
  return { p0, data: JSON.stringify(cs.map((c) => [Math.round((c.t - born) / 60_000), q(c.o), q(c.h), q(c.l), q(c.c), Math.round(c.v)])) };
}
export function unpackCandles(data: string, born: number, p0: number | null): Candle[] {
  if (!p0) return [];
  try {
    return (JSON.parse(data) as number[][]).map(([m, o, h, l, c, v]) => ({ t: born + m! * 60_000, o: o! * p0, h: h! * p0, l: l! * p0, c: c! * p0, v: v! }));
  } catch {
    return [];
  }
}

/**
 * Drops the price prints nobody could trade at: a dead or drained pool sometimes prints one candle hundreds or
 * millions of times above the last price, on dust volume — it made «buy and hold» look like +3000% a trade. The story
 * ends before the first such candle: a jump of more than 50× in five minutes, or 10× on less than $2k of volume.
 * A fall is kept: a drained pool's crash is real for whoever holds the coin.
 */
export const BOGUS = { jump: 50, thinJump: 10, thinVolUsd: 2_000 };
export function cleanCandles(cs: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (const c of cs) {
    const ref = out.length ? out[out.length - 1]!.c : c.o;
    const jump = ref > 0 ? Math.max(c.h, c.c) / ref : Number.POSITIVE_INFINITY;
    if (jump > BOGUS.jump || (jump > BOGUS.thinJump && c.v < BOGUS.thinVolUsd)) break;
    out.push(c);
  }
  return out;
}

/**
 * A coin whose trading stopped for good gets one more candle at its last price, right after its last one: «bought at
 * the last price, then nobody traded again». Without it the history could only buy a coin on a candle with another one
 * after it, so a coin that died in its first ten minutes was not in the history at all (23.12: 25 thousand of 66
 * thousand, left out by «at least 3 candles»; the live learning trades on such coins lost 30 % on average, and the
 * history, blind to them, showed the early strategies at +15…20 % while they lost 7…12 % live). The exit then sees
 * the end of the data: a drained pool sells for nothing, a silent one for half (exitOf). Pure.
 */
export function withLastTrade(cs: Candle[], coversTo: number): Candle[] {
  const last = cs[cs.length - 1];
  if (!last || last.t + STEP_MS + DEAD_AFTER_MS > coversTo) return cs;
  return [...cs, { t: last.t + STEP_MS, o: last.c, h: last.c, l: last.c, c: last.c, v: 0 }];
}
/** trading stopped for good: no candle for this long before the data's end */
const DEAD_AFTER_MS = 30 * 60_000;

/**
 * A coin's liquidity over time as the history knows it: the snapshots, and its liquidity when first seen (liq0). Never
 * the liquidity of today — 23.12: 90 % of the coins have no snapshot in their first hour, the history used today's
 * value for them, and the filters «ликв ≥ $25k / $50k» let the survivors in and kept the dead out (≈ $0 now). A coin
 * with neither counts at LIQ_UNKNOWN, the same for the living and the dead. Pure.
 */
export function liqPoints(snapshots: { t: number; v: number }[], liq0: number | null, firstSeenAt: string): { t: number; v: number }[] {
  if (!liq0 || !(liq0 > 0)) return snapshots;
  const t0 = Date.parse(firstSeenAt);
  if (!Number.isFinite(t0)) return snapshots;
  return [{ t: t0, v: liq0 }, ...snapshots.filter((p) => p.t > t0)];
}
export const LIQ_UNKNOWN = 20_000;

/** rows per query while the history loads: each piece is a short block, with a turn for the event loop between them */
const CHUNK = 2_000;

/**
 * The liquidity known at a moment: the last point at or before it (points sorted by time), else `fallback`. Not the
 * nearest one: 23.12, a snapshot taken minutes after the entry, when the pool was already drained, made the simulator
 * refuse 1 782 coins the learning trades took — and lost 30.6 % on, on average. The history knew the rug in advance.
 */
export function liqAsOf(points: { t: number; v: number }[], t: number, fallback: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? fallback : points[lo - 1]!.v;
}

/**
 * The history, in steps (the speedometer: loading it in one go held REVERSE for ~0.4 s every hour, and then the
 * lab loaded it again). Each `yield` is a place where a caller may give the event loop a turn.
 */
function* storySteps(db: Db): Generator<void, Story[]> {
  const rows: CandleRow[] = [];
  for (let last = -1; ; ) {
    const part = db
      .prepare(
        'SELECT c.token_id, t.symbol, c.born_at, c.covers_h, c.p0, c.supply, c.data, t.liquidity_usd, c.fate, t.rugged, t.liq0, t.first_seen_at FROM pulse_candles c JOIN pulse_tokens t ON t.id = c.token_id WHERE c.candles >= 1 AND c.token_id > ? ORDER BY c.token_id LIMIT ?',
      )
      .all(last, CHUNK) as CandleRow[];
    rows.push(...part);
    if (part.length < CHUNK) break;
    last = part[part.length - 1]!.token_id;
    yield;
  }
  const checks = new Map<number, Story['checks']>();
  for (let last = -1; ; ) {
    const part = db.prepare('SELECT id, token_id, at, score, checklist, rugged FROM pulse_checks WHERE id > ? ORDER BY id LIMIT ?').all(last, CHUNK * 2) as {
      id: number;
      token_id: number;
      at: string;
      score: number | null;
      checklist: string;
      rugged: number;
    }[];
    for (const r of part) {
      let rules: RuleResult[] = [];
      try {
        rules = JSON.parse(r.checklist) as RuleResult[];
      } catch {
        continue;
      }
      const list = checks.get(r.token_id) ?? [];
      list.push({ at: new Date(r.at).getTime(), score: r.score, rules, rugged: r.rugged === 1 });
      checks.set(r.token_id, list);
    }
    if (part.length < CHUNK * 2) break;
    last = part[part.length - 1]!.id;
    yield;
  }
  for (const list of checks.values()) list.sort((x, y) => x.at - y.at);
  yield;
  const liq = new Map<number, { t: number; v: number }[]>();
  for (let last = -1; ; ) {
    const part = db
      .prepare('SELECT rowid AS rid, token_id, at, liquidity_usd FROM pulse_snapshots WHERE rowid > ? AND liquidity_usd IS NOT NULL AND liquidity_usd > 0 ORDER BY rowid LIMIT ?')
      .all(last, CHUNK * 5) as { rid: number; token_id: number; at: string; liquidity_usd: number }[];
    for (const r of part) {
      const list = liq.get(r.token_id) ?? [];
      list.push({ t: new Date(r.at).getTime(), v: r.liquidity_usd });
      liq.set(r.token_id, list);
    }
    if (part.length < CHUNK * 5) break;
    last = part[part.length - 1]!.rid;
    yield;
  }
  for (const list of liq.values()) list.sort((x, y) => x.t - y.t);
  const sol = loadSolSeries(db);
  const solTrend = (t: number): number | null => solTrendAt(sol, t);
  yield;
  const out: Story[] = [];
  for (const r of rows) {
    const born = new Date(r.born_at).getTime();
    const points = liqPoints(liq.get(r.token_id) ?? [], r.liq0, r.first_seen_at);
    const raw = unpackCandles(r.data, born, r.p0);
    const candles = withLastTrade(cleanCandles(raw), born + r.covers_h * 3_600_000);
    // a story cut at a bogus print covers only up to it
    const coversTo = candles.length < raw.length && candles.length ? candles[candles.length - 1]!.t + STEP_MS : born + r.covers_h * 3_600_000;
    out.push({
      id: r.token_id,
      symbol: r.symbol,
      born,
      coversTo,
      candles,
      supply: r.supply,
      // 'gone' (the pool not in the answer) is unknown, not drained: dead pairs and coins on the curve still hold money.
      // No fate yet but the learning trades saw the pool drained (shadow.ts liquidityPulled): drained
      pulled: r.fate === 'pulled' || (r.fate !== 'alive' && r.rugged === 1),
      fateKnown: r.fate !== null,
      launchLiq: !!r.liq0 && r.liq0 > 0,
      checks: checks.get(r.token_id) ?? [],
      solTrend,
      liqAt: (t: number) => liqAsOf(points, t, LIQ_UNKNOWN),
      liqSeen: (t: number) => liqAsOf(points, t, Number.NaN),
    });
    if (out.length % 1_000 === 0) yield;
  }
  return out;
}

export function loadStories(db: Db): Story[] {
  const g = storySteps(db);
  for (let r = g.next(); ; r = g.next()) if (r.done) return r.value;
}

/** the same history, with a turn for the event loop between the pieces */
export async function loadStoriesSoft(db: Db, air: { breathe(): Promise<void> }): Promise<Story[]> {
  const g = storySteps(db);
  for (let r = g.next(); ; r = g.next()) {
    if (r.done) return r.value;
    await air.breathe();
  }
}

// ── what happens to new coins at all ────────────────────────────────────────

function rowOf(label: string, xs: { max: number; last: number }[]): GlobalRow {
  const n = xs.length;
  const share = (f: (x: { max: number; last: number }) => boolean) => (n ? r2((xs.filter(f).length / n) * 100, 1) : null);
  return {
    label,
    n,
    doubledPct: share((x) => x.max >= 2),
    x5Pct: share((x) => x.max >= 5),
    diedPct: share((x) => x.last <= 0.1),
    medianMax: r2(median(xs.map((x) => x.max))),
    medianLast: r2(median(xs.map((x) => x.last))),
  };
}

/** New launches only (found among new pools: the ones found later via trending are survivors and would flatter the numbers). */
export function globalReport(db: Db): GlobalReport {
  const rows = db
    .prepare(
      `SELECT c.born_at, c.covers_h, c.max_mult, c.last_mult, c.peak_min, t.dex_paid, t.stage,
              (SELECT score FROM pulse_checks k WHERE k.token_id = t.id ORDER BY k.at LIMIT 1) AS score
       FROM pulse_candles c JOIN pulse_tokens t ON t.id = c.token_id
       WHERE c.candles >= 3 AND t.found_via = 'new-pools' AND c.max_mult IS NOT NULL`,
    )
    .all() as { born_at: string; covers_h: number; max_mult: number; last_mult: number; peak_min: number | null; dex_paid: number; stage: string; score: number | null }[];
  const xs = rows.map((r) => ({ ...r, max: r.max_mult, last: r.last_mult, hour: new Date(r.born_at).getHours() }));
  const pick = (f: (x: (typeof xs)[number]) => boolean) => xs.filter(f);
  return {
    n: xs.length,
    medianCoverH: r2(median(xs.map((x) => x.covers_h)), 1),
    medianPeakMin: r2(median(xs.filter((x) => x.peak_min !== null).map((x) => x.peak_min!)), 0),
    all: rowOf('все новые', xs),
    byScore: [
      rowOf('без проверки', pick((x) => x.score === null)),
      rowOf('оценка 0–39', pick((x) => x.score !== null && x.score < 40)),
      rowOf('оценка 40–69', pick((x) => x.score !== null && x.score >= 40 && x.score < 70)),
      rowOf('оценка 70–100', pick((x) => x.score !== null && x.score >= 70)),
    ],
    byDexPaid: [rowOf('Dex paid', pick((x) => x.dex_paid === 1)), rowOf('без Dex paid', pick((x) => x.dex_paid !== 1))],
    byHour: [
      rowOf('запуск 00–06', pick((x) => x.hour < 6)),
      rowOf('запуск 06–12', pick((x) => x.hour >= 6 && x.hour < 12)),
      rowOf('запуск 12–18', pick((x) => x.hour >= 12 && x.hour < 18)),
      rowOf('запуск 18–24', pick((x) => x.hour >= 18)),
    ],
    byMigrated: [rowOf('ушли на пул', pick((x) => x.stage === 'migrated')), rowOf('остались на кривой', pick((x) => x.stage !== 'migrated'))],
  };
}

/**
 * All strategies over the history (sorted by launch), and the global picture, in steps: each `yield` is a place for a
 * turn of the event loop. `flatRange` gives the idea's % per trade on the stories [from, to) — the Rust core when there.
 */
export function* reportSteps(
  db: Db,
  stories: Story[],
  o: { now: Date; solUsd: number | null; fr: Friction; startSol?: number },
  flatRange: (s: Strategy, from: number, to: number, solUsd: number) => number[] = (s, from, to, solUsd) => flatPcts(s, stories.slice(from, to), solUsd, o.fr),
): Generator<void, BacktestReport> {
  const solUsd = o.solUsd && o.solUsd > 0 ? o.solUsd : 150;
  const startSol = o.startSol ?? 10;
  let from: number | null = null;
  let to: number | null = null;
  for (const st of stories) {
    from = from === null ? st.born : Math.min(from, st.born);
    to = to === null ? st.born : Math.max(to, st.born);
  }
  // the newest coins are kept aside: a strategy chosen on the older ones must hold on them too
  const cut = Math.floor(stories.length * (1 - ADMIT.testShare));
  const random = STRATEGIES.find((s) => s.id === 'random')!;
  const randomTrain = r2(mean(flatRange(random, 0, cut, solUsd)), 1);
  const judge = (s: Strategy): StrategyResult => {
    const res = playStrategy(s, stories, { startSol, solUsd, fr: o.fr });
    return { ...res, verdict: verdictOf(res, flatRange(s, 0, cut, solUsd), flatRange(s, cut, stories.length, solUsd), randomTrain) };
  };
  const strategies: StrategyResult[] = [];
  for (const s of STRATEGIES) {
    yield;
    strategies.push(judge(s));
  }
  const variants: StrategyResult[] = [];
  for (const s of VARIANTS) {
    yield;
    variants.push(judge(s));
  }
  variants.sort((a, b) => (b.verdict!.testMeanPct ?? -1e9) - (a.verdict!.testMeanPct ?? -1e9));
  yield;
  return {
    at: o.now.toISOString(),
    tokens: stories.length,
    from: from === null ? null : new Date(from).toISOString(),
    to: to === null ? null : new Date(to).toISOString(),
    solUsd,
    startSol,
    risk: RISK,
    strategies,
    variants,
    global: globalReport(db),
  };
}

/** All strategies over all the history, and the global picture (at once: tests and the demo). */
export function runBacktests(db: Db, o: { now: Date; solUsd: number | null; fr: Friction; startSol?: number }): BacktestReport {
  const g = reportSteps(db, loadStories(db).sort((a, b) => a.born - b.born), o);
  for (let r = g.next(); ; r = g.next()) if (r.done) return r.value;
}

/** The verdicts as plain lines, for the trader's and the reviewer's evidence. */
export function backtestText(r: BacktestReport | null): string {
  if (!r || !r.tokens) return 'Истории для проверки стратегий пока нет (свечи монет копятся: первые через 2 часа после запуска монеты).';
  const sol = (n: number | null) => (n === null ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(4)} SOL`);
  const g = r.global.all;
  return [
    `Проверка стратегий на истории: ${r.tokens} монет, счёт ${r.startSol} SOL, правила риска как у Трейдера.`,
    ...r.strategies.map(
      (s) =>
        `[${s.id}] ${s.name}${s.baseline ? ' [эталон]' : ''}${s.verdict ? ` — ${s.verdict.text}` : ''}: сигналов ${s.signals}, сделок ${s.trades}, средняя сделка ${sol(s.stats.expectancySol)}, в плюс ${s.stats.winRate ?? '—'}%, средний выигрыш ${sol(s.stats.avgWinSol)} / проигрыш ${sol(s.stats.avgLossSol)}, худшая ${sol(s.stats.worstSol)} (${s.stats.worstPctOfEquity ?? '—'}% счёта), итог ${r.startSol} → ${s.endEquity} SOL; сама идея без счёта: ${s.flat.meanPct ?? '—'}% в среднем на сделку`,
    ),
    ...(r.variants ?? []).slice(0, 6).map(
      (s) => `[${s.id}] ${s.name} — ${s.verdict?.text ?? '—'}: сигналов ${s.signals}, на старых ${s.verdict?.trainMeanPct ?? '—'}%, на свежих ${s.verdict?.testMeanPct ?? '—'}% на сделку, средняя сделка на счёте ${sol(s.stats.expectancySol)}`,
    ),
    `Допущены к демо-счёту: ${admitted(r).map((s) => s.id).join(', ') || 'ни одна — Трейдер не входит, учимся на истории'}.`,
    `Новые монеты вообще (${r.global.n}): дошли до ×2 — ${g.doubledPct ?? '—'}%, до ×5 — ${g.x5Pct ?? '—'}%, умерли (≤10% цены) — ${g.diedPct ?? '—'}%, пик в среднем на ${r.global.medianPeakMin ?? '—'}-й минуте.`,
  ].join('\n');
}
