import { Breather } from '@main/core/breathe';
import { forgetHistory, sharedHistory } from './history-cache';
import { SESSIONS, SOL_EDGE, SOL_HOURS, SOL_WAYS } from './regime';
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import type { CoreHistory } from './core-backtest';
import { flatPcts, hash, STRATEGIES, VARIANTS, type Friction, type Story, type Strategy } from './backtest';

/**
 * The strategy lab (29.11, Lelouch: «чтобы бесконечно у нас обучался агент торговать … поиск по стратегиям … понимать
 * реально, когда пойдут вверх победные стратегии»).
 *
 * The search never stops: every minute new strategies are made from building blocks (the entry: age, volume, a move, a
 * dip from the peak, a market cap window, the safety check; the exit: take, stop, trailing stop, holding time), from
 * scratch, by changing one part of a good one, or by crossing two good ones. Each is played over the whole history.
 *
 * Searching more finds more — and more luck: among ten thousand tries some look great by chance. So the ladder is:
 *  1. tried     judged on the older coins (train). Good enough there → checked on the newer coins it was not chosen on.
 *  2. shadow    held on the newer coins too → it trades «вперёд»: every signal on a live coin opens a learning trade
 *               (virtual, no account limits, no daily stop). The future is the one test no search can overfit.
 *  3. admitted  enough learning trades, in plus, and above the luck bar (which rises with how many strategies were tried
 *               forward) → it may trade the demo account under the risk rules.
 *     dropped   fell into minus on the newer coins, or forward, or proved nothing in many trades.
 * A strategy that stops working forward goes back down; a better one replaces it.
 */

export const LAB = {
  /** the search's share of a minute, ms, and at most this many strategies per minute */
  budgetMs: 400,
  maxPerTick: 150,
  /** the older share of the coins the search learns on; the newer rest checks it */
  trainShare: 0.65,
  /** tried strategies kept (the best by score); the rest are forgotten, only counted */
  keepTried: 1500,
  /** at most `perFamily` of one family and `perEntry` with the very same entry trade forward at once: variety, not 40 clones */
  shadow: { minTrain: 30, minValid: 10, minTrainZ: 1.5, overRandomPct: 3, max: 80, perFamily: 20, perEntry: 2 },
  /** no cap on how many are admitted (04.12, Lelouch: «лучших нужно отбирать быстрее, а не ставить рамки в 5»): every one
   *  that passes trades the demo account in SOL, and the account's risk rules decide the money. `demoMin`: after this many
   *  closed demo trades a strategy in minus in SOL (real fees and slippage, which learning trades do not pay) is dropped */
  admit: { minFwd: 30, zMin: 1.65, zMax: 3, demoMin: 15 },
  /** a shadow with this many learning trades and no admission makes room for others */
  giveUpFwd: 150,
  /** from this many, a shadow that could not reach the luck bar even at its pace so far makes room earlier (30.11) */
  futilityFwd: 60,
  /** history reloaded at most this often */
  reloadMs: 10 * 60_000,
};

export type LabStatus = 'tried' | 'shadow' | 'admitted' | 'dropped';

// ── the building blocks ─────────────────────────────────────────────────────

export const P = {
  age: [
    [2, 10],
    [5, 30],
    [10, 60],
    [10, 120],
    [15, 240],
    [30, 360],
    [60, 720],
  ] as [number, number][],
  vol: [1_000, 2_000, 5_000, 10_000, 20_000, 50_000],
  moveMin: [5, 15, 30, 60],
  moveFrom: [5, 10, 20, 30, 50, 80, 120],
  moveSpan: [2, 3, 5, 10],
  dipFrom: [20, 30, 40, 50, 60, 70],
  dipSpan: [10, 20, 30],
  mcap: [
    [5_000, 15_000],
    [10_000, 30_000],
    [20_000, 40_000],
    [30_000, 60_000],
    [50_000, 150_000],
    [100_000, 500_000],
    [300_000, 2_000_000],
  ] as [number, number][],
  score: [50, 60, 70, 80, 90],
  /** the last one: no take (let it run) */
  tp: [20, 30, 50, 80, 120, 200, 400, 1000, 100_000],
  /** the last one: no stop */
  sl: [8, 12, 20, 30, 45, 60, 100],
  hold: [15, 30, 60, 120, 240, 480, 1440],
  /** 0 = no trailing stop */
  trail: [0, 15, 25, 35, 50],
  arm: [20, 50, 100, 200],
  /** the world's part that is awake (regime.ts SESSIONS); absent in the genome = any time */
  session: SESSIONS.map((s) => s.id),
  /** SOL's way over the last hours; absent = either */
  sol: [...SOL_WAYS],
  /** the pool's liquidity at entry, USD; absent = any (30.11: the strongest sign in the learning trades) */
  /** anti-rug: the first check's top-10 share at most, and with it the insiders or the linked wallets (30.11 night) */
  guard: [{ top10Max: 15 }, { top10Max: 25 }, { top10Max: 25, insidersMax: 15 }, { top10Max: 30, linkedMax: 2 }] as { top10Max: number; insidersMax?: number; linkedMax?: number }[],
  liq: [
    [10_000, 1e12],
    [25_000, 1e12],
    [25_000, 100_000],
    [50_000, 1e12],
    [50_000, 250_000],
  ] as [number, number][],
  /**
   * 05.12, six TikToks of Lelouch on memecoins. «Вторая волна» (werksiz): not the start, not the first dump — the coin
   * fell `ddMin`% from its peak and the last `min` minutes it only stood within `rangePct`%
   */
  base: [
    { min: 30, rangePct: 15, ddMin: 40 },
    { min: 30, rangePct: 25, ddMin: 50 },
    { min: 60, rangePct: 20, ddMin: 50 },
    { min: 60, rangePct: 30, ddMin: 60 },
    { min: 120, rangePct: 30, ddMin: 60 },
  ],
  /** «global fees paid ≥ 1.5 SOL» (Insentos, Axiom): the volume since the launch, USD — the fees grow with it (~1%) */
  cum: [10_000, 25_000, 50_000, 100_000, 250_000],
  /** «половина на ×2» (werksiz): sell half at +X%, the rest's stop is the entry */
  half: [50, 100, 200],
  /** 13.12: the holders are not smeared — the coins that looked safest were drained most often (backtest.ts crowd) */
  crowd: [{ top10Min: 15 }, { top10Min: 20 }, { top10Min: 30 }, { scoreMax: 84 }, { top10Min: 15, scoreMax: 84 }] as { top10Min?: number; scoreMax?: number }[],
};

/** A strategy as indices into P: what the search changes, crosses and remembers. */
export interface Genome {
  age: number;
  vol: number;
  move: [number, number, number] | null;
  dip: [number, number] | null;
  mcap: number | null;
  score: number | null;
  tp: number;
  sl: number;
  hold: number;
  trail: number;
  arm: number;
  /** optional, so the strategies found before 30.11 keep their ids: index into P.session / P.sol */
  session?: number;
  sol?: number;
  /** optional too: index into P.liq */
  liq?: number;
  /** optional too: index into P.guard */
  guard?: number;
  /** optional too (05.12): index into P.base («вторая волна»), P.cum (volume since the launch), P.half (half at +X%) */
  base?: number;
  cum?: number;
  half?: number;
  /** optional too (05.12): 1 = only coins whose developer has no bad past (no rug, not a serial launcher) */
  dev?: number;
  /** optional too (13.12): index into P.crowd */
  crowd?: number;
}

export const FAMILIES = ['momentum', 'dip', 'mcap', 'checked', 'early', 'wave', 'seed'] as const;
export type Family = (typeof FAMILIES)[number];

export function familyOf(g: Genome): Family {
  if (g.base !== undefined) return 'wave';
  if (g.dip) return 'dip';
  if (g.move) return 'momentum';
  if (g.mcap !== null) return 'mcap';
  if (g.score !== null) return 'checked';
  return 'early';
}

const pick = (rnd: () => number, n: number): number => Math.floor(rnd() * n);
const clampI = (i: number, n: number): number => Math.max(0, Math.min(n - 1, i));

export function randomGenome(rnd: () => number): Genome {
  const fam = pick(rnd, 5);
  const g: Genome = {
    age: fam === 4 ? pick(rnd, 2) : pick(rnd, P.age.length),
    vol: pick(rnd, P.vol.length),
    move: fam === 0 ? [pick(rnd, P.moveMin.length), pick(rnd, P.moveFrom.length), pick(rnd, P.moveSpan.length)] : null,
    dip: fam === 1 ? [pick(rnd, P.dipFrom.length), pick(rnd, P.dipSpan.length)] : null,
    mcap: fam === 2 ? pick(rnd, P.mcap.length) : null,
    score: fam === 3 || rnd() < 0.15 ? pick(rnd, P.score.length) : null,
    tp: pick(rnd, P.tp.length),
    sl: pick(rnd, P.sl.length - 1),
    hold: pick(rnd, P.hold.length),
    trail: rnd() < 0.4 ? 1 + pick(rnd, P.trail.length - 1) : 0,
    arm: pick(rnd, P.arm.length),
  };
  // a third of them let the winner run: no take, a trailing stop instead
  if (rnd() < 0.3) {
    g.tp = P.tp.length - 1;
    if (!g.trail) g.trail = 1 + pick(rnd, P.trail.length - 1);
  }
  // some only trade while one part of the world is awake, or while SOL goes one way (30.11: the world's state)
  if (rnd() < 0.25) g.session = pick(rnd, P.session.length);
  if (rnd() < 0.2) g.sol = pick(rnd, P.sol.length);
  // and a good share look at the pool's depth: thin pools lost in the learning trades (30.11)
  if (rnd() < 0.4) g.liq = pick(rnd, P.liq.length);
  // and look at who holds the coin: a dev at 0 % is no guarantee, the top 10 tell more (30.11 night)
  if (rnd() < 0.3) g.guard = pick(rnd, P.guard.length);
  // 05.12 (the TikToks): some wait for the second wave instead of the start or the first dump — it needs a coin old
  // enough to have had a peak, a dump and a quiet hour
  if (rnd() < 0.15) {
    g.base = pick(rnd, P.base.length);
    g.move = null;
    g.dip = null;
    g.age = Math.max(g.age, 3);
  }
  // some ask for the volume since the launch (the fees all traders paid), some sell half on the way up
  if (rnd() < 0.2) g.cum = pick(rnd, P.cum.length);
  // some look at the developer's past first
  if (rnd() < 0.2) g.dev = 1;
  if (rnd() < 0.25) {
    const h = pick(rnd, P.half.length);
    if (P.tp[g.tp]! > P.half[h]!) g.half = h;
  }
  // 13.12: some ask that the holders are not smeared (the safest-looking coins were drained most often)
  if (rnd() < 0.2) g.crowd = pick(rnd, P.crowd.length);
  return g;
}

/** One small change: a neighbour value of one part, or a part switched on or off. */
export function mutate(g0: Genome, rnd: () => number): Genome {
  const g: Genome = { ...g0, move: g0.move ? [...g0.move] : null, dip: g0.dip ? [...g0.dip] : null };
  const step = () => (rnd() < 0.5 ? -1 : 1);
  const times = rnd() < 0.3 ? 2 : 1;
  for (let i = 0; i < times; i++) {
    switch (pick(rnd, 20)) {
      case 0:
        g.age = clampI(g.age + step(), P.age.length);
        break;
      case 1:
        g.vol = clampI(g.vol + step(), P.vol.length);
        break;
      case 2:
        if (!g.move || rnd() < 0.15) g.move = g.move ? null : [pick(rnd, P.moveMin.length), pick(rnd, P.moveFrom.length), pick(rnd, P.moveSpan.length)];
        else {
          const k = pick(rnd, 3);
          const len = [P.moveMin.length, P.moveFrom.length, P.moveSpan.length][k]!;
          g.move[k] = clampI(g.move[k]! + step(), len);
        }
        break;
      case 3:
        if (!g.dip || rnd() < 0.15) g.dip = g.dip ? null : [pick(rnd, P.dipFrom.length), pick(rnd, P.dipSpan.length)];
        else {
          const k = pick(rnd, 2);
          g.dip[k] = clampI(g.dip[k]! + step(), k ? P.dipSpan.length : P.dipFrom.length);
        }
        break;
      case 4:
        g.mcap = g.mcap === null ? pick(rnd, P.mcap.length) : rnd() < 0.25 ? null : clampI(g.mcap + step(), P.mcap.length);
        break;
      case 5:
        g.score = g.score === null ? pick(rnd, P.score.length) : rnd() < 0.3 ? null : clampI(g.score + step(), P.score.length);
        break;
      case 6:
        g.tp = clampI(g.tp + step(), P.tp.length);
        break;
      case 7:
        g.sl = clampI(g.sl + step(), P.sl.length);
        break;
      case 8:
        g.hold = clampI(g.hold + step(), P.hold.length);
        break;
      case 9:
        g.trail = clampI(g.trail + step(), P.trail.length);
        break;
      case 11:
        if (g.session === undefined) g.session = pick(rnd, P.session.length);
        else if (rnd() < 0.35) delete g.session;
        else g.session = (g.session + 1) % P.session.length;
        break;
      case 12:
        if (g.sol === undefined) g.sol = pick(rnd, P.sol.length);
        else if (rnd() < 0.4) delete g.sol;
        else g.sol = 1 - g.sol;
        break;
      case 13:
        if (g.liq === undefined) g.liq = pick(rnd, P.liq.length);
        else if (rnd() < 0.3) delete g.liq;
        else g.liq = clampI(g.liq + step(), P.liq.length);
        break;
      case 14:
        if (g.guard === undefined) g.guard = pick(rnd, P.guard.length);
        else if (rnd() < 0.3) delete g.guard;
        else g.guard = clampI(g.guard + step(), P.guard.length);
        break;
      case 15:
        // the second wave is an entry of its own: switching it on puts the move and the dip away
        if (g.base === undefined) {
          g.base = pick(rnd, P.base.length);
          g.move = null;
          g.dip = null;
          g.age = Math.max(g.age, 3);
        } else if (rnd() < 0.3) delete g.base;
        else g.base = clampI(g.base + step(), P.base.length);
        break;
      case 16:
        if (g.cum === undefined) g.cum = pick(rnd, P.cum.length);
        else if (rnd() < 0.3) delete g.cum;
        else g.cum = clampI(g.cum + step(), P.cum.length);
        break;
      case 17:
        if (g.half === undefined) g.half = pick(rnd, P.half.length);
        else if (rnd() < 0.3) delete g.half;
        else g.half = clampI(g.half + step(), P.half.length);
        break;
      case 18:
        if (g.dev === undefined) g.dev = 1;
        else delete g.dev;
        break;
      case 19:
        if (g.crowd === undefined) g.crowd = pick(rnd, P.crowd.length);
        else if (rnd() < 0.3) delete g.crowd;
        else g.crowd = clampI(g.crowd + step(), P.crowd.length);
        break;
      default:
        g.arm = clampI(g.arm + step(), P.arm.length);
    }
  }
  // a half at or above the take never comes: the take ends the trade first
  if (g.half !== undefined && P.tp[g.tp]! <= P.half[g.half]!) delete g.half;
  // a move or a dip switched on beside the second wave: the wave goes, one entry at a time
  if (g.base !== undefined && (g.move || g.dip)) delete g.base;
  return g;
}

/** The entry of one, the exit of the other. */
export function cross(a: Genome, b: Genome): Genome {
  return {
    age: a.age,
    vol: a.vol,
    move: a.move ? [...a.move] : null,
    dip: a.dip ? [...a.dip] : null,
    mcap: a.mcap,
    score: a.score,
    tp: b.tp,
    sl: b.sl,
    hold: b.hold,
    trail: b.trail,
    arm: b.arm,
    ...(a.session !== undefined ? { session: a.session } : {}),
    ...(a.sol !== undefined ? { sol: a.sol } : {}),
    ...(a.liq !== undefined ? { liq: a.liq } : {}),
    ...(a.guard !== undefined ? { guard: a.guard } : {}),
    ...(a.base !== undefined ? { base: a.base } : {}),
    ...(a.cum !== undefined ? { cum: a.cum } : {}),
    ...(a.dev !== undefined ? { dev: a.dev } : {}),
    ...(a.crowd !== undefined ? { crowd: a.crowd } : {}),
    // the half is part of the exit: the other's, if its take leaves room for it
    ...(b.half !== undefined && P.tp[b.tp]! > P.half[b.half]! ? { half: b.half } : {}),
  };
}

export const genomeId = (g: Genome): string => `g${hash(JSON.stringify(g)).toString(36)}`;

const money = (n: number): string => (n >= 1e6 ? `$${n / 1e6}M` : `$${Math.round(n / 1e3)}k`);
const hours = (min: number): string => (min < 60 ? `${min} мин` : `${min / 60} ч`);

export const FAMILY_NAME: Record<Family, string> = {
  momentum: 'Импульс',
  dip: 'Откат от пика',
  mcap: 'Окно капитализации',
  checked: 'Чек-лист',
  early: 'Ранний вход',
  wave: 'Вторая волна',
  seed: 'Исходная',
};

/** The playable strategy, with its name and a plain description. */
export function toStrategy(g: Genome): Strategy {
  const [a0, a1] = P.age[g.age]!;
  const entry: Strategy['entry'] = { minAgeMin: a0, maxAgeMin: a1, minVolUsd1h: P.vol[g.vol]! };
  const parts: string[] = [`монете ${a0}–${a1} мин`, `объём за час ≥ ${money(P.vol[g.vol]!)}`];
  if (g.move) {
    const min = P.moveMin[g.move[0]]!;
    const from = P.moveFrom[g.move[1]]!;
    const to = from * P.moveSpan[g.move[2]]!;
    entry.move = { min, fromPct: from, toPct: to };
    parts.push(`за ${min} мин +${from}…+${to}%`);
  }
  if (g.dip) {
    const from = P.dipFrom[g.dip[0]]!;
    const to = Math.min(95, from + P.dipSpan[g.dip[1]]!);
    entry.dip = { fromPct: from, toPct: to };
    parts.push(`цена на ${from}–${to}% ниже пика`);
  }
  if (g.mcap !== null) {
    const [f, t] = P.mcap[g.mcap]!;
    entry.mcap = { from: f, to: t };
    parts.push(`капитализация ${money(f)}–${money(t)}`);
  }
  if (g.score !== null) {
    entry.check = { minScore: P.score[g.score]!, noHardFlags: true };
    parts.push(`проверка ≥ ${P.score[g.score]} без красных флагов`);
  }
  const ses = g.session !== undefined ? SESSIONS[g.session] : undefined;
  if (ses) {
    entry.session = { fromH: ses.fromH, toH: ses.toH };
    parts.push(`только в сессию «${ses.name}» (${ses.fromH}–${ses.toH} UTC)`);
  }
  const way = g.sol !== undefined ? SOL_WAYS[g.sol] : undefined;
  if (way) {
    entry.sol = way;
    parts.push(way === 'up' ? `SOL за ${SOL_HOURS} ч вырос ≥ ${SOL_EDGE}%` : `SOL за ${SOL_HOURS} ч упал ≥ ${SOL_EDGE}%`);
  }
  const lq = g.liq !== undefined ? P.liq[g.liq] : undefined;
  if (lq) {
    entry.liq = { from: lq[0], to: lq[1] };
    parts.push(lq[1] >= 1e12 ? `ликвидность пула ≥ ${money(lq[0])}` : `ликвидность пула ${money(lq[0])}–${money(lq[1])}`);
  }
  const gd = g.guard !== undefined ? P.guard[g.guard] : undefined;
  if (gd) {
    entry.guard = { ...gd };
    parts.push(`антираг: топ-10 ≤ ${gd.top10Max}%${gd.insidersMax !== undefined ? `, инсайдеры ≤ ${gd.insidersMax}%` : ''}${gd.linkedMax !== undefined ? ', без связанных кошельков' : ''}`);
  }
  const bs = g.base !== undefined ? P.base[g.base] : undefined;
  if (bs) {
    entry.base = { ...bs };
    parts.push(`вторая волна: цена ≥ ${bs.ddMin}% ниже пика и ${hours(bs.min)} стоит в коридоре ${bs.rangePct}%`);
  }
  const cum = g.cum !== undefined ? P.cum[g.cum] : undefined;
  if (cum) {
    entry.cumVolUsd = cum;
    parts.push(`объём с запуска ≥ ${money(cum)} (≈ комиссии всех трейдеров ≥ ${'$'}${Math.round(cum / 100)})`);
  }
  if (g.dev) {
    entry.devClean = true;
    parts.push('дев без плохого прошлого (не рагал, не запускает пачками)');
  }
  const cr = g.crowd !== undefined ? P.crowd[g.crowd] : undefined;
  if (cr) {
    entry.crowd = { ...cr };
    parts.push(`держатели не размазаны:${cr.top10Min !== undefined ? ` топ-10 ≥ ${cr.top10Min}%` : ''}${cr.scoreMax !== undefined ? ` оценка проверки ≤ ${cr.scoreMax}` : ''}`);
  }
  const tp = P.tp[g.tp]!;
  const sl = P.sl[g.sl]!;
  const holdMin = P.hold[g.hold]!;
  const trail = P.trail[g.trail]!;
  const arm = P.arm[g.arm]!;
  const half = g.half !== undefined && P.half[g.half]! < tp ? P.half[g.half]! : 0;
  const exits = [tp >= 100_000 ? 'без тейка' : `тейк +${tp}%`, sl >= 100 ? 'без стопа' : `стоп −${sl}%`];
  if (half) exits.unshift(`половина на +${half}%, у остатка стоп в точке входа`);
  if (trail) exits.push(`трейлинг −${trail}% от лучшей цены после +${arm}%`);
  exits.push(`держать до ${hours(holdMin)}`);
  const fam = familyOf(g);
  const key = bs
    ? `−${bs.ddMin}%+, коридор ${bs.rangePct}% ${hours(bs.min)}`
    : g.dip
      ? `−${entry.dip!.fromPct}…${entry.dip!.toPct}%`
      : g.move
        ? `+${entry.move!.fromPct}% за ${entry.move!.min} мин`
        : g.mcap !== null
          ? `${money(entry.mcap!.from)}–${money(entry.mcap!.to)}`
          : g.score !== null
            ? `≥ ${entry.check!.minScore}`
            : `${a0}–${a1} мин`;
  const exitKey = `${half ? `½+${half} · ` : ''}${tp >= 100_000 ? 'без тейка' : `+${tp}`}/${sl >= 100 ? 'без стопа' : `−${sl}`}${trail ? ` · трейл ${trail}` : ''} · ${hours(holdMin)}`;
  return {
    id: genomeId(g),
    name: `${FAMILY_NAME[fam]} ${key}${lq ? ` · ликв ${lq[1] >= 1e12 ? `≥${money(lq[0])}` : `${money(lq[0])}–${money(lq[1])}`}` : ''}${cum ? ` · объём≥${money(cum)}` : ''}${g.dev ? ' · дев чист' : ''}${cr ? ` · держатели${cr.top10Min !== undefined ? ` топ10≥${cr.top10Min}%` : ''}${cr.scoreMax !== undefined ? ` оценка≤${cr.scoreMax}` : ''}` : ''}${gd ? ` · топ10≤${gd.top10Max}%` : ''}${ses ? ` · ${ses.name}` : ''}${way ? ` · SOL${way === 'up' ? '↑' : '↓'}` : ''} · ${exitKey}`,
    about: `${FAMILY_NAME[fam]}: ${parts.join(', ')}. Выход: ${exits.join(', ')}.`,
    entry,
    tp,
    sl,
    holdMin,
    ...(trail ? { trail, trailArm: arm } : {}),
    ...(half ? { half } : {}),
  };
}

// ── judging ─────────────────────────────────────────────────────────────────

export interface PctStats {
  n: number;
  mean: number | null;
  sd: number | null;
  /** how many standard errors the mean is above zero: luck rarely gives more than 2 */
  z: number | null;
  /** the mean without the best 2% of trades (at least one): a few lucky ×100 do not make a strategy */
  robust: number | null;
  sum: number;
}

const r1 = (n: number | null): number | null => (n === null || !Number.isFinite(n) ? null : Math.round(n * 10) / 10);
const r2 = (n: number | null): number | null => (n === null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);

export function pctStats(xs: number[]): PctStats {
  const n = xs.length;
  const sum = xs.reduce((a, b) => a + b, 0);
  if (!n) return { n, mean: null, sd: null, z: null, robust: null, sum: 0 };
  const mean = sum / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : null;
  const z = sd === null ? null : sd === 0 ? (mean > 0 ? 10 : mean < 0 ? -10 : 0) : mean / (sd / Math.sqrt(n));
  const cut = Math.max(1, Math.floor(n * 0.02));
  const robust = n > cut ? (sum - [...xs].sort((a, b) => b - a).slice(0, cut).reduce((a, b) => a + b, 0)) / (n - cut) : null;
  return { n, mean: r1(mean), sd: r1(sd), z: r2(z), robust: r1(robust), sum: r1(sum) ?? 0 };
}

/**
 * The luck bar: the best of N strategies that are all pure luck scores about √(2·ln N) standard errors. A forward result
 * counts only above it — so trying more strategies raises the bar instead of flooding the account with lucky ones.
 */
export function luckBar(triedForward: number): number {
  return r2(Math.min(LAB.admit.zMax, Math.max(LAB.admit.zMin, Math.sqrt(2 * Math.log(Math.max(2, triedForward)))))) ?? LAB.admit.zMin;
}

interface Split {
  at: number;
  coins: number;
  train: Story[];
  valid: Story[];
  randomTrain: number | null;
  /** the same stories on the Rust core (train first, then valid): 8× faster judging; null = the TypeScript path */
  core: CoreHistory | null;
}

/** flatPcts on the train or the valid part of a split, on the core when it is there (same numbers, core-backtest.test.ts) */
function pcts(s: Strategy, sp: Pick<Split, 'train' | 'valid' | 'core'>, part: 'train' | 'valid', solUsd: number, fr: Friction): number[] {
  if (!sp.core) return flatPcts(s, sp[part], solUsd, fr);
  const cut = sp.train.length;
  return part === 'train' ? sp.core.flat(s, 0, cut, solUsd, fr) : sp.core.flat(s, cut, cut + sp.valid.length, solUsd, fr);
}
const splits = new WeakMap<Db, Split>();

/** the lab's split of the shared history (history-cache.ts: the replay and the lab hold one copy, on one core) */
async function splitOf(db: Db, now: number, fr: Friction, solUsd: number, air: Breather, fresh = false): Promise<Split> {
  // the look back runs right after the hourly replay, which has just loaded the history: a couple of minutes is fresh
  const h = await sharedHistory(db, now, fresh ? 2 * 60_000 : LAB.reloadMs, air);
  const had = splits.get(db);
  if (had && had.at === h.at && !fresh) return had;
  const stories = h.stories;
  const cut = Math.floor(stories.length * LAB.trainShare);
  const train = stories.slice(0, cut);
  const valid = stories.slice(cut);
  const core = h.core;
  const random = STRATEGIES.find((s) => s.id === 'random')!;
  const r = pctStats(pcts(random, { train, valid, core }, 'train', solUsd, fr));
  const s: Split = { at: h.at, coins: stories.length, train, valid, randomTrain: r.mean, core };
  splits.set(db, s);
  return s;
}
/** forget the cached history (tests, or after the history changed a lot) */
export const forgetLabCache = (db: Db): void => {
  forgetHistory(db);
  splits.delete(db);
};

/** train score: the robust mean in standard errors — what the search climbs */
const scoreOf = (st: PctStats): number => (st.n < LAB.shadow.minTrain || st.robust === null || !st.sd ? -99 : r2(st.robust / (st.sd / Math.sqrt(st.n))) ?? -99);

interface Judged {
  train: PctStats;
  valid: PctStats | null;
  score: number;
  /** null = may go to the shadow; text = why not */
  why: string | null;
}

function judge(s: Strategy, sp: Split, solUsd: number, fr: Friction): Judged {
  const train = pctStats(pcts(s, sp, 'train', solUsd, fr));
  const score = scoreOf(train);
  const g = LAB.shadow;
  const no = (why: string, valid: PctStats | null = null): Judged => ({ train, valid, score, why });
  if (train.n < g.minTrain) return no(`мало сигналов на старых монетах: ${train.n} из ${g.minTrain}`);
  if ((train.robust ?? -1) <= 0) return no('на старых монетах в минус без 2% лучших сделок (живёт на паре джекпотов)');
  if ((train.z ?? 0) < g.minTrainZ) return no(`плюс на старых слабый: ${train.z} < ${g.minTrainZ} ст. ошибки`);
  if (sp.randomTrain !== null && (train.mean ?? 0) < sp.randomTrain + g.overRandomPct) return no('не лучше случайного входа');
  const valid = pctStats(pcts(s, sp, 'valid', solUsd, fr));
  if (valid.n < g.minValid) return no(`мало сигналов на новых монетах: ${valid.n} из ${g.minValid}`, valid);
  if ((valid.mean ?? -1) <= 0 || (valid.robust ?? -1) <= 0) return no('на новых монетах, которых не видела, в минус', valid);
  return { train, valid, score, why: null };
}

// ── the store ───────────────────────────────────────────────────────────────

interface LabRow {
  id: string;
  family: Family;
  name: string;
  about: string;
  strategy: string;
  genome: string | null;
  born_at: string;
  gen: number;
  parent: string | null;
  status: LabStatus;
  status_at: string | null;
  status_why: string | null;
  judged_at: string | null;
  coins: number | null;
  train_n: number | null;
  train_mean: number | null;
  train_robust: number | null;
  train_z: number | null;
  valid_n: number | null;
  valid_mean: number | null;
  score: number | null;
  fwd_n: number;
  fwd_mean: number | null;
  fwd_robust: number | null;
  fwd_z: number | null;
  fwd_sum: number | null;
}

const TRIED_KEY = 'pulse.lab.tried';
const RUN_KEY = 'pulse.lab.lastRun';

const countOf = (db: Db, status: LabStatus): number => (db.prepare('SELECT COUNT(*) AS n FROM pulse_lab WHERE status = ?').get(status) as { n: number }).n;
/** strategies that ever traded forward: the N of the luck bar */
const triedForward = (db: Db): number => (db.prepare("SELECT COUNT(*) AS n FROM pulse_lab WHERE status IN ('shadow', 'admitted') OR fwd_n > 0").get() as { n: number }).n;

function setStatus(db: Db, id: string, status: LabStatus, why: string, at: string): void {
  db.prepare('UPDATE pulse_lab SET status = ?, status_at = ?, status_why = ? WHERE id = ?').run(status, at, why.slice(0, 200), id);
}

function saveJudged(db: Db, id: string, j: Judged, coins: number, at: string): void {
  db.prepare('UPDATE pulse_lab SET judged_at = ?, coins = ?, train_n = ?, train_mean = ?, train_robust = ?, train_z = ?, valid_n = ?, valid_mean = ?, score = ? WHERE id = ?').run(
    at,
    coins,
    j.train.n,
    j.train.mean,
    j.train.robust,
    j.train.z,
    j.valid?.n ?? null,
    j.valid?.mean ?? null,
    j.score,
    id,
  );
}

function insert(db: Db, s: Strategy, family: Family, genome: Genome | null, parent: string | null, gen: number, at: string): void {
  db.prepare('INSERT OR IGNORE INTO pulse_lab (id, family, name, about, strategy, genome, born_at, gen, parent, status, status_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    s.id,
    family,
    s.name,
    s.about,
    JSON.stringify(s),
    genome ? JSON.stringify(genome) : null,
    at,
    gen,
    parent,
    'tried',
    at,
  );
}

interface LiveRow {
  id: string;
  family: Family;
  name: string;
  strategy: string;
  score: number;
  fwd_n: number;
  train_n: number | null;
  train_mean: number | null;
  valid_n: number | null;
}
/** Two strategies that took the same trades on the history: the same counts on both halves and nearly the same mean. */
const sameStats = (a: Pick<LiveRow, 'train_n' | 'valid_n' | 'train_mean'>, b: Pick<LiveRow, 'train_n' | 'valid_n' | 'train_mean'>): boolean =>
  a.train_n !== null && a.train_n === b.train_n && a.valid_n === b.valid_n && Math.abs((a.train_mean ?? 0) - (b.train_mean ?? 0)) < 1;

/**
 * After a rejudge the history numbers move, and strategies let in as different may turn out to be one: of each such group
 * only one keeps learning (the one furthest forward, then the strongest); the others that have barely started step back.
 */
function dropTwins(db: Db, at: string): number {
  const live = db.prepare("SELECT id, family, name, strategy, score, fwd_n, train_n, train_mean, valid_n FROM pulse_lab WHERE status = 'shadow' ORDER BY fwd_n DESC, score DESC").all() as LiveRow[];
  const kept: LiveRow[] = [];
  let n = 0;
  for (const r of live) {
    const twin = kept.find((k) => k.name === r.name || sameStats(k, r));
    if (twin && r.fwd_n < 5) {
      setStatus(db, r.id, 'tried', `близнец «${twin.name}»: те же сделки — место отдано другим`, at);
      n++;
    } else kept.push(r);
  }
  return n;
}

/** The judged strategy climbs to the shadow when it held on the newer coins and there is room (in all, in its family, for its entry). */
function promoteFromHistory(db: Db, id: string, j: Judged, at: string): void {
  if (j.why) {
    db.prepare("UPDATE pulse_lab SET status_why = ? WHERE id = ? AND status = 'tried'").run(j.why, id);
    return;
  }
  const me = db.prepare('SELECT family, strategy FROM pulse_lab WHERE id = ?').get(id) as { family: Family; strategy: string } | undefined;
  if (!me) return;
  const entryOf = (s: string) => JSON.stringify(parse<Strategy>(s)?.entry ?? null);
  const mine = entryOf(me.strategy);
  const live = db.prepare("SELECT id, family, name, strategy, score, fwd_n, train_n, train_mean, valid_n FROM pulse_lab WHERE status = 'shadow' AND id <> ? ORDER BY score ASC").all(id) as LiveRow[];
  const myName = (db.prepare('SELECT name FROM pulse_lab WHERE id = ?').get(id) as { name: string }).name;
  // other words for the same trades: the same name, or the same signals with nearly the same result — one place for all of them
  const sameTrades = live.filter((r) => r.name === myName || sameStats(r, { train_n: j.train.n, valid_n: j.valid?.n ?? null, train_mean: j.train.mean }));
  const sameEntry = live.filter((r) => entryOf(r.strategy) === mine);
  const sameFamily = live.filter((r) => r.family === me.family);
  // where it has to win a place: among its twins, the same entry, the same family, or all of them
  const group = sameTrades.length
    ? sameTrades
    : sameEntry.length >= LAB.shadow.perEntry
      ? sameEntry
      : sameFamily.length >= LAB.shadow.perFamily
        ? sameFamily
        : live.length >= LAB.shadow.max
          ? live
          : null;
  if (group) {
    // the weakest that has not started trading forward yet gives way to a better one
    const weakest = group.find((r) => r.fwd_n < 5);
    if (!weakest || weakest.score >= j.score) {
      db.prepare("UPDATE pulse_lab SET status_why = ? WHERE id = ? AND status = 'tried'").run('прошла историю, ждёт места в учебной торговле', id);
      return;
    }
    setStatus(db, weakest.id, 'tried', 'уступила место более сильной', at);
  }
  setStatus(db, id, 'shadow', `история: старые ${fmt(j.train.mean)} (${j.train.n}), новые ${fmt(j.valid?.mean ?? null)} (${j.valid?.n ?? 0}) → учебные сделки вперёд`, at);
}
const fmt = (n: number | null): string => (n === null ? '—' : `${n > 0 ? '+' : ''}${n}%`);

/** The hand-made strategies and the first variants start the population. */
function seed(db: Db, at: string): void {
  if ((db.prepare('SELECT COUNT(*) AS n FROM pulse_lab').get() as { n: number }).n) return;
  for (const s of [...STRATEGIES.filter((x) => !x.baseline), ...VARIANTS]) insert(db, s, 'seed', null, null, 0, at);
}

const parse = <T>(s: string | null): T | null => {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
};

export interface LabStepResult {
  tried: number;
  shadow: number;
  coins: number;
}

/** One minute of search: new strategies, judged on the history; the good ones go to the shadow. */
export async function labStep(ctx: AppContext, fr: Friction, solUsd: number, rnd: () => number = Math.random): Promise<LabStepResult> {
  const air = new Breather();
  const db = ctx.db;
  const at = nowIso(ctx.clock);
  const now = ctx.clock.now().getTime();
  seed(db, at);
  const sp = await splitOf(db, now, fr, solUsd, air);
  if (sp.coins < 50) return { tried: 0, shadow: 0, coins: sp.coins };
  let tried = 0;
  const before = countOf(db, 'shadow');
  // first, whatever was inserted but never judged (the seeds)
  for (const r of db.prepare('SELECT id, strategy FROM pulse_lab WHERE judged_at IS NULL LIMIT 40').all() as { id: string; strategy: string }[]) {
    const s = parse<Strategy>(r.strategy);
    if (!s) continue;
    const j = judge(s, sp, solUsd, fr);
    saveJudged(db, r.id, j, sp.coins, at);
    promoteFromHistory(db, r.id, j, at);
    tried++;
  }
  // the best of every family, so the search does not narrow to one idea
  const parents = (
    db
      .prepare(
        `SELECT id, genome, gen, family FROM (SELECT id, genome, gen, family, score, ROW_NUMBER() OVER (PARTITION BY family ORDER BY score DESC) AS k FROM pulse_lab
           WHERE genome IS NOT NULL AND train_n >= ? AND status <> 'dropped') WHERE k <= 12 ORDER BY score DESC`,
      )
      .all(LAB.shadow.minTrain) as { id: string; genome: string; gen: number; family: Family }[]
  )
    .map((p) => ({ ...p, g: parse<Genome>(p.genome)! }))
    .filter((p) => p.g);
  const families = [...new Set(parents.map((p) => p.family))];
  const exists = db.prepare('SELECT 1 FROM pulse_lab WHERE id = ?');
  // the budget counts the lab's own time; between strategies the rest of REVERSE gets a turn (13.12)
  while (tried < LAB.maxPerTick && air.own() < LAB.budgetMs) {
    await air.breathe();
    let g: Genome | null = null;
    let parent: (typeof parents)[number] | null = null;
    for (let attempt = 0; attempt < 12 && !g; attempt++) {
      const r = rnd();
      let c: Genome;
      if (parents.length < 5 || r < 0.3) c = randomGenome(rnd);
      else if (r < 0.8) {
        // half the time within one family picked at random; better parents are picked more often
        const fam = rnd() < 0.5 ? families[pick(rnd, families.length)] : undefined;
        const pool = fam ? parents.filter((p) => p.family === fam) : parents;
        parent = pool[Math.floor(rnd() ** 2 * pool.length)]!;
        c = mutate(parent.g, rnd);
      } else {
        parent = parents[pick(rnd, parents.length)]!;
        c = cross(parent.g, parents[pick(rnd, parents.length)]!.g);
      }
      if (!exists.get(genomeId(c))) g = c;
    }
    if (!g) break;
    const s = toStrategy(g);
    insert(db, s, familyOf(g), g, parent?.id ?? null, (parent?.gen ?? 0) + (parent ? 1 : 0), at);
    const j = judge(s, sp, solUsd, fr);
    saveJudged(db, s.id, j, sp.coins, at);
    promoteFromHistory(db, s.id, j, at);
    tried++;
  }
  ctx.state.set(TRIED_KEY, String(Number(ctx.state.get(TRIED_KEY) ?? '0') + tried));
  recordRun(ctx, sp.coins);
  return { tried, shadow: Math.max(0, countOf(db, 'shadow') - before), coins: sp.coins };
}

/**
 * The hourly look back: the history grew, so the shadow and the best tried strategies are judged again on the new split;
 * a shadow that turned to minus on the newer coins before it traded forward is dropped. The weakest tried are forgotten.
 */
export async function labRejudge(ctx: AppContext, fr: Friction, solUsd: number): Promise<number> {
  const air = new Breather();
  const db = ctx.db;
  const at = nowIso(ctx.clock);
  const sp = await splitOf(db, ctx.clock.now().getTime(), fr, solUsd, air, true);
  if (sp.coins < 50) return 0;
  const rows = db
    .prepare("SELECT id, status, strategy, fwd_n FROM pulse_lab WHERE status IN ('shadow', 'admitted') UNION ALL SELECT * FROM (SELECT id, status, strategy, fwd_n FROM pulse_lab WHERE status = 'tried' ORDER BY score DESC LIMIT 200)")
    .all() as { id: string; status: LabStatus; strategy: string; fwd_n: number }[];
  for (const r of rows) {
    await air.breathe();
    const s = parse<Strategy>(r.strategy);
    if (!s) continue;
    const j = judge(s, sp, solUsd, fr);
    saveJudged(db, r.id, j, sp.coins, at);
    if (r.status === 'tried') promoteFromHistory(db, r.id, j, at);
    // forward results outweigh the history once there are some; before that the history decides
    else if (r.status === 'shadow' && r.fwd_n < 10 && j.why) setStatus(db, r.id, 'dropped', `история изменилась: ${j.why}`, at);
  }
  dropTwins(db, at);
  // forget the weakest tried (they are counted, and would fail again)
  db.prepare(`DELETE FROM pulse_lab WHERE status = 'tried' AND fwd_n = 0 AND id NOT IN (SELECT id FROM pulse_lab WHERE status = 'tried' ORDER BY score DESC LIMIT ${LAB.keepTried})`).run();
  db.prepare("DELETE FROM pulse_lab WHERE status = 'dropped' AND fwd_n = 0 AND status_at < ?").run(new Date(ctx.clock.now().getTime() - 3 * 86_400_000).toISOString());
  return rows.length;
}

/**
 * The forward verdict, after learning trades closed: the numbers of every shadow and admitted strategy from its own
 * closed learning trades, and the ladder up or down.
 */
export function labForward(ctx: AppContext): string[] {
  const db = ctx.db;
  const at = nowIso(ctx.clock);
  const out: string[] = [];
  const rows = db.prepare("SELECT id, name, status, family FROM pulse_lab WHERE status IN ('shadow', 'admitted')").all() as { id: string; name: string; status: LabStatus; family: string }[];
  if (!rows.length) return out;
  const pnl = db.prepare("SELECT pnl_pct FROM pulse_shadow WHERE strategy = ? AND status = 'closed' AND pnl_pct IS NOT NULL");
  const bar = luckBar(triedForward(db));
  const a = LAB.admit;
  type Row = { id: string; name: string; status: LabStatus; family: string; st: ReturnType<typeof pctStats> };
  const all: Row[] = rows.map((r) => {
    const st = pctStats((pnl.all(r.id) as { pnl_pct: number }[]).map((x) => x.pnl_pct));
    db.prepare('UPDATE pulse_lab SET fwd_n = ?, fwd_mean = ?, fwd_robust = ?, fwd_z = ?, fwd_sum = ? WHERE id = ?').run(st.n, st.mean, st.robust, st.z, st.sum, r.id);
    return { ...r, st };
  });
  const z = (r: Row) => r.st.z ?? -99;
  const passes = (r: Row) => r.st.n >= a.minFwd && (r.st.mean ?? 0) > 0 && (r.st.robust ?? 0) > 0 && z(r) >= bar;
  const demo = demoStats(db);

  // 1. the admitted: the demo account in SOL is the real test; the learning trades still watch the edge
  for (const r of all.filter((x) => x.status === 'admitted')) {
    const d = demo.get(r.id);
    if (d && d.n >= a.demoMin && d.sumSol < 0) {
      setStatus(db, r.id, 'dropped', `на демо-счёте в минус: ${d.n} сделок, ${d.sumSol.toFixed(3)} SOL (комиссии и проскальзывание съедают учебный плюс)`, at);
      r.status = 'dropped';
      out.push(`снята с демо-счёта и отброшена: ${r.name}`);
    } else if (r.st.n >= a.minFwd && ((r.st.robust ?? 0) <= 0 || z(r) < 1)) {
      setStatus(db, r.id, 'shadow', `вперёд перестала держать плюс (${fmt(r.st.mean)}, ${r.st.z} ст. ошибки) — снята с демо-счёта, учится дальше`, at);
      r.status = 'shadow';
      out.push(`снята с демо-счёта: ${r.name}`);
    }
  }
  // 2. every shadow that passed goes to the demo account at once: no places to wait for
  for (const r of all.filter((x) => x.status === 'shadow' && passes(x))) {
    setStatus(db, r.id, 'admitted', `вперёд: ${r.st.n} учебных сделок, ${fmt(r.st.mean)} в среднем, ${r.st.z} ст. ошибки ≥ планки ${bar}`, at);
    r.status = 'admitted';
    out.push(`допущена к демо-счёту: ${r.name}`);
  }

  // 3. the shadows that did not pass: down when losing or hopeless
  for (const r of all.filter((x) => x.status === 'shadow' && !passes(x))) {
    const st = r.st;
    if (st.n >= a.minFwd && (st.mean ?? 0) <= 0) {
      setStatus(db, r.id, 'dropped', `вперёд в минус: ${st.n} учебных сделок, ${fmt(st.mean)} в среднем`, at);
      out.push(`отброшена: ${r.name}`);
    } else if (st.n >= 15 && (st.z ?? 0) <= -2) {
      // 30.11: plainly losing already — no need to wait for 30
      setStatus(db, r.id, 'dropped', `вперёд уверенно в минус: ${st.n} учебных сделок, ${fmt(st.mean)} в среднем, ${st.z} ст. ошибки`, at);
      out.push(`отброшена: ${r.name}`);
    } else if (st.n >= LAB.futilityFwd && (st.z ?? 0) * Math.sqrt(LAB.giveUpFwd / st.n) < bar - 1) {
      // 30.11 (faster learning): even at the same pace it would not come near the luck bar by the last trade
      const proj = Math.round((st.z ?? 0) * Math.sqrt(LAB.giveUpFwd / st.n) * 100) / 100;
      setStatus(db, r.id, 'dropped', `не дотянется до планки ${bar}: при том же темпе к ${LAB.giveUpFwd} сделкам было бы ${proj} ст. ошибки`, at);
      out.push(`отброшена: ${r.name}`);
    } else if (st.n >= LAB.giveUpFwd) {
      setStatus(db, r.id, 'dropped', `за ${st.n} учебных сделок не поднялась выше планки удачи`, at);
      out.push(`отброшена: ${r.name}`);
    }
  }
  return out;
}

function recordRun(ctx: AppContext, coins: number): void {
  const now = ctx.clock.now().getTime();
  const last = Number(ctx.state.get(RUN_KEY) ?? '0');
  if (now - last < 10 * 60_000) return;
  ctx.state.set(RUN_KEY, String(now));
  const db = ctx.db;
  const best = db.prepare("SELECT MAX(fwd_mean) AS m FROM pulse_lab WHERE fwd_n >= 10 AND status IN ('shadow', 'admitted')").get() as { m: number | null };
  const pos = db.prepare("SELECT COUNT(*) AS n FROM pulse_lab WHERE fwd_n >= 10 AND fwd_mean > 0 AND status IN ('shadow', 'admitted')").get() as { n: number };
  const trades = db.prepare("SELECT COUNT(*) AS n FROM pulse_shadow WHERE status = 'closed'").get() as { n: number };
  db.prepare('INSERT INTO pulse_lab_runs (at, tried, coins, shadow, admitted, fwd_trades, best_fwd, positive_fwd) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    new Date(now).toISOString(),
    Number(ctx.state.get(TRIED_KEY) ?? '0'),
    coins,
    countOf(db, 'shadow'),
    countOf(db, 'admitted'),
    trades.n,
    best.m,
    pos.n,
  );
  db.prepare('DELETE FROM pulse_lab_runs WHERE id <= (SELECT id FROM pulse_lab_runs ORDER BY id DESC LIMIT 1 OFFSET 1000)').run();
}

// ── what the others read ────────────────────────────────────────────────────

/** Each strategy's closed demo trades: how many and the SOL they made, fees and slippage paid. */
export function demoStats(db: Db): Map<string, { n: number; sumSol: number }> {
  const rows = db.prepare("SELECT strategy, COUNT(*) AS n, COALESCE(SUM(pnl_sol), 0) AS s FROM pulse_paper_trades WHERE status = 'closed' AND strategy IS NOT NULL GROUP BY strategy").all() as { strategy: string; n: number; s: number }[];
  return new Map(rows.map((r) => [r.strategy, { n: r.n, sumSol: r.s }]));
}

/** The strategies the forward test admitted to the demo account: the best on the demo account first (SOL per trade, once
 *  it has a few trades there), then by the learning trades. When several fire on one coin, the first takes it. */
export function labAdmitted(db: Db): Strategy[] {
  if (!hasTable(db, 'pulse_lab')) return [];
  const rows = db.prepare("SELECT id, strategy, fwd_z FROM pulse_lab WHERE status = 'admitted'").all() as { id: string; strategy: string; fwd_z: number | null }[];
  const demo = hasTable(db, 'pulse_paper_trades') ? demoStats(db) : new Map<string, { n: number; sumSol: number }>();
  // SOL per demo trade once there are 5 of them; until then 0 — after the proven, before the losing
  const perTrade = (id: string) => { const d = demo.get(id); return d && d.n >= 5 ? d.sumSol / d.n : 0; };
  return rows
    .sort((x, y) => perTrade(y.id) - perTrade(x.id) || (y.fwd_z ?? -99) - (x.fwd_z ?? -99))
    .map((r) => parse<Strategy>(r.strategy))
    .filter((s): s is Strategy => !!s);
}

/** The strategies that trade forward (learning trades): the shadow and the admitted. */
export function labLive(db: Db): Strategy[] {
  if (!hasTable(db, 'pulse_lab')) return [];
  return (db.prepare("SELECT strategy FROM pulse_lab WHERE status IN ('shadow', 'admitted') ORDER BY score DESC").all() as { strategy: string }[]).map((r) => parse<Strategy>(r.strategy)).filter((s): s is Strategy => !!s);
}

/** The lab in plain lines, for the trader's and the reviewer's evidence. */
export function labText(ctx: AppContext): string {
  const db = ctx.db;
  if (!hasTable(db, 'pulse_lab')) return '';
  const tried = Number(ctx.state.get(TRIED_KEY) ?? '0');
  const top = db.prepare("SELECT name, status, train_mean, valid_mean, fwd_n, fwd_mean, fwd_z FROM pulse_lab WHERE status IN ('shadow', 'admitted') ORDER BY (status = 'admitted') DESC, fwd_z DESC, score DESC LIMIT 8").all() as {
    name: string;
    status: LabStatus;
    train_mean: number | null;
    valid_mean: number | null;
    fwd_n: number;
    fwd_mean: number | null;
    fwd_z: number | null;
  }[];
  const trades = db.prepare("SELECT COUNT(*) AS n FROM pulse_shadow WHERE status = 'closed'").get() as { n: number };
  return [
    `Лаборатория: проверено стратегий ${tried}, учебных сделок закрыто ${trades.n}, планка удачи ${luckBar(triedForward(db))} ст. ошибки, для допуска нужно ≥ ${LAB.admit.minFwd} учебных сделок.`,
    ...top.map((r) => `- ${r.status === 'admitted' ? '[допущена] ' : ''}${r.name}: история старые ${fmt(r.train_mean)}, новые ${fmt(r.valid_mean)}; вперёд ${r.fwd_n} сделок, ${fmt(r.fwd_mean)} в среднем, ${r.fwd_z ?? '—'} ст. ошибки`),
  ].join('\n');
}

export interface LabStrategyRow {
  id: string;
  family: Family;
  name: string;
  about: string;
  status: LabStatus;
  statusWhy: string | null;
  statusAt: string | null;
  bornAt: string;
  gen: number;
  trainN: number | null;
  trainMean: number | null;
  trainRobust: number | null;
  trainZ: number | null;
  validN: number | null;
  validMean: number | null;
  score: number | null;
  fwdN: number;
  fwdMean: number | null;
  fwdRobust: number | null;
  fwdZ: number | null;
  fwdSum: number | null;
  /** closed demo-account trades of this strategy and the SOL they made, fees and slippage paid */
  demoN: number;
  demoSol: number;
  open: number;
}

export interface LabTrade {
  id: number;
  strategy: string;
  name: string;
  symbol: string;
  tokenId: number;
  openedAt: string;
  status: 'open' | 'closed';
  closedAt: string | null;
  lastPct: number;
  bestPct: number;
  pnlPct: number | null;
  exitReason: string | null;
}

export interface LabBoard {
  tried: number;
  triedHour: number;
  coins: number;
  counts: Record<LabStatus, number>;
  openTrades: number;
  tradesToday: number;
  closedTrades: number;
  bar: number;
  minFwd: number;
  runs: { at: string; tried: number; shadow: number; admitted: number; fwdTrades: number; bestFwd: number | null; positiveFwd: number }[];
  rows: LabStrategyRow[];
  trades: LabTrade[];
}

export function labBoard(ctx: AppContext, q: string, status: LabStatus | 'all' | 'live', family: Family | 'all'): LabBoard {
  const db = ctx.db;
  const now = ctx.clock.now();
  const counts = { tried: 0, shadow: 0, admitted: 0, dropped: 0 } as Record<LabStatus, number>;
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM pulse_lab GROUP BY status').all() as { status: LabStatus; n: number }[]) counts[r.status] = r.n;
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (status === 'live') where.push("l.status IN ('shadow', 'admitted')");
  else if (status !== 'all') {
    where.push('l.status = ?');
    args.push(status);
  }
  if (family !== 'all') {
    where.push('l.family = ?');
    args.push(family);
  }
  // the words are matched here, not in SQL: SQLite lowers only Latin letters, and the names are Russian
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const hit = (r: LabRow) => {
    const text = `${r.name} ${r.about} ${r.id} ${r.status_why ?? ''} ${FAMILY_NAME[r.family] ?? ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const demo = hasTable(db, 'pulse_paper_trades') ? demoStats(db) : new Map<string, { n: number; sumSol: number }>();
  const rows = (
    db
      .prepare(
        `SELECT l.*, (SELECT COUNT(*) FROM pulse_shadow s WHERE s.strategy = l.id AND s.status = 'open') AS open FROM pulse_lab l
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY CASE l.status WHEN 'admitted' THEN 0 WHEN 'shadow' THEN 1 WHEN 'tried' THEN 2 ELSE 3 END, COALESCE(l.fwd_z, -99) DESC, COALESCE(l.score, -99) DESC
         LIMIT ?`,
      )
      .all(...args, words.length ? 5_000 : 200) as (LabRow & { open: number })[]
  )
    .filter(hit)
    .slice(0, 200)
    .map(
    (r): LabStrategyRow => ({
      id: r.id,
      family: r.family,
      name: r.name,
      about: r.about,
      status: r.status,
      statusWhy: r.status_why,
      statusAt: r.status_at,
      bornAt: r.born_at,
      gen: r.gen,
      trainN: r.train_n,
      trainMean: r.train_mean,
      trainRobust: r.train_robust,
      trainZ: r.train_z,
      validN: r.valid_n,
      validMean: r.valid_mean,
      score: r.score,
      fwdN: r.fwd_n,
      fwdMean: r.fwd_mean,
      fwdRobust: r.fwd_robust,
      fwdZ: r.fwd_z,
      fwdSum: r.fwd_sum,
      demoN: demo.get(r.id)?.n ?? 0,
      demoSol: Math.round((demo.get(r.id)?.sumSol ?? 0) * 1000) / 1000,
      open: r.open,
    }),
  );
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const n = (sql: string, ...a: string[]) => (db.prepare(sql).get(...a) as { n: number }).n;
  const runs = (db.prepare('SELECT at, tried, shadow, admitted, fwd_trades, best_fwd, positive_fwd FROM pulse_lab_runs ORDER BY id DESC LIMIT 144').all() as { at: string; tried: number; shadow: number; admitted: number; fwd_trades: number; best_fwd: number | null; positive_fwd: number }[])
    .reverse()
    .map((r) => ({ at: r.at, tried: r.tried, shadow: r.shadow, admitted: r.admitted, fwdTrades: r.fwd_trades, bestFwd: r.best_fwd, positiveFwd: r.positive_fwd }));
  const hourAgo = runs.filter((r) => Date.parse(r.at) <= now.getTime() - 3_600_000).pop();
  const tried = Number(ctx.state.get(TRIED_KEY) ?? '0');
  const trades = (
    db
      .prepare(
        `SELECT s.id, s.strategy, COALESCE(l.name, s.strategy) AS name, s.symbol, s.token_id, s.opened_at, s.status, s.closed_at, s.last_mult, s.best_mult, s.pnl_pct, s.exit_reason
         FROM pulse_shadow s LEFT JOIN pulse_lab l ON l.id = s.strategy ORDER BY COALESCE(s.closed_at, s.opened_at) DESC LIMIT 40`,
      )
      .all() as { id: number; strategy: string; name: string; symbol: string; token_id: number; opened_at: string; status: 'open' | 'closed'; closed_at: string | null; last_mult: number; best_mult: number; pnl_pct: number | null; exit_reason: string | null }[]
  ).map(
    (r): LabTrade => ({
      id: r.id,
      strategy: r.strategy,
      name: r.name,
      symbol: r.symbol,
      tokenId: r.token_id,
      openedAt: r.opened_at,
      status: r.status,
      closedAt: r.closed_at,
      lastPct: Math.round((r.last_mult - 1) * 1000) / 10,
      bestPct: Math.round((r.best_mult - 1) * 1000) / 10,
      pnlPct: r.pnl_pct,
      exitReason: r.exit_reason,
    }),
  );
  return {
    tried,
    triedHour: hourAgo ? Math.max(0, tried - hourAgo.tried) : 0,
    coins: splits.get(db)?.coins ?? 0,
    counts,
    openTrades: n("SELECT COUNT(*) AS n FROM pulse_shadow WHERE status = 'open'"),
    tradesToday: n('SELECT COUNT(*) AS n FROM pulse_shadow WHERE opened_at >= ?', day.toISOString()),
    closedTrades: n("SELECT COUNT(*) AS n FROM pulse_shadow WHERE status = 'closed'"),
    bar: luckBar(triedForward(db)),
    minFwd: LAB.admit.minFwd,
    runs,
    rows,
    trades,
  };
}
