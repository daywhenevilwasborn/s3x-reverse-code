import { SESSIONS, SOL_EDGE, SOL_HOURS, SOL_WAYS } from './regime';
import { hash, type Strategy } from './backtest';

// The genome of the lab's strategies (lab.ts): the building blocks an entry and an exit are made of, the families,
// and how a genome is made from scratch, changed in one part, crossed with another, and turned into a strategy.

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
  /** the pool's liquidity at entry, USD; absent = any (the strongest sign in the learning trades) */
  /** anti-rug: the first check's top-10 share at most, and with it the insiders or the linked wallets */
  guard: [{ top10Max: 15 }, { top10Max: 25 }, { top10Max: 25, insidersMax: 15 }, { top10Max: 30, linkedMax: 2 }] as { top10Max: number; insidersMax?: number; linkedMax?: number }[],
  liq: [
    [10_000, 1e12],
    [25_000, 1e12],
    [25_000, 100_000],
    [50_000, 1e12],
    [50_000, 250_000],
  ] as [number, number][],
  /**
   * «Вторая волна», the second wave: not the start, not the first dump — the coin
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
  /** the holders are not smeared — the coins that looked safest were drained most often (backtest.ts crowd) */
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
  /** optional, so the strategies found earlier keep their ids: index into P.session / P.sol */
  session?: number;
  sol?: number;
  /** optional too: index into P.liq */
  liq?: number;
  /** optional too: index into P.guard */
  guard?: number;
  /** optional too: index into P.base («вторая волна»), P.cum (volume since the launch), P.half (half at +X%) */
  base?: number;
  cum?: number;
  half?: number;
  /** optional too: 1 = only coins whose developer has no bad past (no rug, not a serial launcher) */
  dev?: number;
  /** optional too: index into P.crowd */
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

export const pick = (rnd: () => number, n: number): number => Math.floor(rnd() * n);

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
  // some only trade while one part of the world is awake, or while SOL goes one way (the world's state)
  if (rnd() < 0.25) g.session = pick(rnd, P.session.length);
  if (rnd() < 0.2) g.sol = pick(rnd, P.sol.length);
  // and a good share look at the pool's depth: thin pools lost in the learning trades
  if (rnd() < 0.4) g.liq = pick(rnd, P.liq.length);
  // and look at who holds the coin: a dev at 0 % is no guarantee, the top 10 tell more
  if (rnd() < 0.3) g.guard = pick(rnd, P.guard.length);
  // some traders wait for the second wave instead of the start or the first dump — it needs a coin old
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
  // some ask that the holders are not smeared (the safest-looking coins were drained most often)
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

export const money = (n: number): string => (n >= 1e6 ? `$${n / 1e6}M` : `$${Math.round(n / 1e3)}k`);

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
