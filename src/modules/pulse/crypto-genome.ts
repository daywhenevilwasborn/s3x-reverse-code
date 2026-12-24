
// The genome of a crypto strategy: its families and parameters, made at random, crossed, changed, named.

// ── strategies ──────────────────────────────────────────────────────────────

export type CFamily = 'trend' | 'breakout' | 'meanrev' | 'momentum' | 'squeeze' | 'pullback' | 'any';
// 'any' is never searched (CP.fam): it is the market's twin of a strategy (crypto-sim.ts marketTwin), entering at any hour

export interface CGenome {
  fam: CFamily;
  side: 'long' | 'short';
  /** trend: fast average · breakout: hours of the range · meanrev: RSI level · momentum: hours looked back ·
   *  squeeze: hours the bands are compared over · pullback: the RSI level it comes back up through */
  a: number;
  /** trend: slow average · meanrev: trend filter average (0 none) · momentum: threshold % · pullback: the trend's average */
  b: number;
  /** 1 only while BTC is above its 200-hour average, −1 only below, 0 any */
  btc: number;
  /** a volume spike over the 20-hour average, × (0 none) */
  vol: number;
  /** a session index (SESSIONS), −1 any */
  session: number;
  tp: number;
  sl: number;
  trail: number;
  hold: number;
  /** the stop in ATRs instead of % (the same rule fits BTC and DOGE), the target then 2× the stop; absent = % stop */
  atr?: number;
  /** the perpetual's funding at the entry: 1 hot (> 0.03 % / 8 h, the longs crowd), −1 negative (shorts pay), 2 calm; absent = any */
  fund?: number;
}

export const CP = {
  fam: ['trend', 'breakout', 'meanrev', 'momentum', 'squeeze', 'pullback'] as const,
  a: {
    trend: [8, 12, 20, 50],
    breakout: [12, 24, 48, 96, 168],
    meanrev: [20, 25, 30, 35],
    momentum: [6, 12, 24, 72],
    squeeze: [60, 120, 240],
    pullback: [35, 40, 45],
  } as Record<CFamily, number[]>,
  b: {
    trend: [26, 50, 100, 200],
    breakout: [0],
    meanrev: [0, 50, 200],
    momentum: [1, 2, 3, 5, 8],
    squeeze: [0],
    pullback: [100, 200],
  } as Record<CFamily, number[]>,
  btc: [0, 0, 1, -1],
  vol: [0, 0, 1.5, 2, 3],
  session: [-1, -1, -1, 0, 1, 2],
  tp: [0, 1, 2, 3, 5, 8, 12],
  sl: [1, 2, 3, 5, 8, 12],
  trail: [0, 0, 2, 3, 5],
  hold: [6, 12, 24, 48, 96, 168],
  atr: [0, 0, 1.5, 2, 3],
  fund: [0, 0, 0, 1, -1, 2],
};

const pickOf = <T>(xs: readonly T[], rnd: () => number): T => xs[Math.floor(rnd() * xs.length)]!;

export function randomCGenome(rnd: () => number): CGenome {
  const fam = pickOf(CP.fam, rnd);
  const a = pickOf(CP.a[fam], rnd);
  let b = pickOf(CP.b[fam], rnd);
  if (fam === 'trend' && b <= a) b = CP.b.trend.find((x) => x > a) ?? 200;
  return {
    fam,
    side: rnd() < 0.5 ? 'long' : 'short',
    a,
    b,
    btc: pickOf(CP.btc, rnd),
    vol: pickOf(CP.vol, rnd),
    session: pickOf(CP.session, rnd),
    tp: pickOf(CP.tp, rnd),
    sl: pickOf(CP.sl, rnd),
    trail: pickOf(CP.trail, rnd),
    hold: pickOf(CP.hold, rnd),
    ...(() => {
      const atr = pickOf(CP.atr, rnd);
      return atr ? { atr } : {};
    })(),
    ...(() => {
      const fund = pickOf(CP.fund, rnd);
      return fund ? { fund } : {};
    })(),
  };
}

/** The entry of one, the exit of the other. */
export function crossC(a: CGenome, b: CGenome): CGenome {
  const g: CGenome = { ...a, tp: b.tp, sl: b.sl, trail: b.trail, hold: b.hold };
  if (b.atr) g.atr = b.atr;
  else delete g.atr;
  return g;
}

/** One gene changed (the parameter next to it, mostly). */
export function mutateC(g0: CGenome, rnd: () => number): CGenome {
  const g = { ...g0 };
  const near = (xs: readonly number[], x: number) => {
    const i = Math.max(0, xs.indexOf(x));
    return xs[Math.max(0, Math.min(xs.length - 1, i + (rnd() < 0.5 ? -1 : 1)))]!;
  };
  switch (Math.floor(rnd() * 11)) {
    case 0:
      g.a = near(CP.a[g.fam], g.a);
      break;
    case 1:
      g.b = near(CP.b[g.fam], g.b);
      break;
    case 2:
      g.btc = pickOf(CP.btc, rnd);
      break;
    case 3:
      g.vol = pickOf(CP.vol, rnd);
      break;
    case 4:
      g.session = pickOf(CP.session, rnd);
      break;
    case 5:
      g.tp = near(CP.tp, g.tp);
      break;
    case 6:
      g.sl = near(CP.sl, g.sl);
      break;
    case 7:
      g.trail = pickOf(CP.trail, rnd);
      break;
    case 8:
      g.hold = near(CP.hold, g.hold);
      break;
    case 9: {
      const atr = pickOf(CP.atr, rnd);
      if (atr) g.atr = atr;
      else delete g.atr;
      const fund = rnd() < 0.5 ? pickOf(CP.fund, rnd) : g.fund ?? 0;
      if (fund) g.fund = fund;
      else delete g.fund;
      break;
    }
    default:
      g.side = g.side === 'long' ? 'short' : 'long';
  }
  if (g.fam === 'trend' && g.b <= g.a) g.b = CP.b.trend.find((x) => x > g.a) ?? 200;
  return g;
}

export const cGenomeId = (g: CGenome): string => {
  const s = JSON.stringify([g.fam, g.side, g.a, g.b, g.btc, g.vol, g.session, g.tp, g.sl, g.trail, g.hold, ...(g.atr ? [g.atr] : []), ...(g.fund ? ['f', g.fund] : [])]);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `c${(h >>> 0).toString(36)}`;
};

const SESSION_NAME = ['Азия', 'Европа', 'США'];

export function cName(g: CGenome): string {
  const side = g.side === 'long' ? 'лонг' : 'шорт';
  const core =
    g.fam === 'trend'
      ? `Тренд EMA ${g.a}/${g.b}`
      : g.fam === 'breakout'
        ? `Пробой ${g.a} ч`
        : g.fam === 'meanrev'
          ? `Возврат RSI ${g.side === 'long' ? g.a : 100 - g.a}${g.b ? ` · EMA ${g.b}` : ''}`
          : g.fam === 'momentum'
            ? `Импульс ${g.a} ч ${g.b}%`
            : g.fam === 'squeeze'
              ? `Сжатие полос ${g.a} ч → пробой`
              : `Откат в тренде EMA ${g.b} · RSI ${g.side === 'long' ? g.a : 100 - g.a}`;
  const extra = [
    g.btc === 1 ? 'BTC↑' : g.btc === -1 ? 'BTC↓' : '',
    g.vol ? `объём ×${g.vol}` : '',
    g.session >= 0 ? SESSION_NAME[g.session]! : '',
    g.fund === 1 ? 'фандинг > 0,03%' : g.fund === -1 ? 'фандинг < 0' : g.fund === 2 ? 'фандинг спокойный' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const exit = g.atr
    ? `стоп ${g.atr}×ATR${g.tp ? ' · цель 2:1' : ''}${g.trail ? ` · трейл ${g.trail}` : ''} · ${g.hold} ч`
    : `${g.tp ? `+${g.tp}` : 'без цели'}/−${g.sl}${g.trail ? ` · трейл ${g.trail}` : ''} · ${g.hold} ч`;
  return `${core} · ${side}${extra ? ` · ${extra}` : ''} · ${exit}`;
}
