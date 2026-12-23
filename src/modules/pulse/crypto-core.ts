import { core, out, put, type CoreExports } from '@main/native/core';
import { CRYPTO } from './crypto-config';
import type { Series } from './crypto-data';
import type { CFamily, CGenome } from './crypto-genome';
import type { CTrade } from './crypto-sim';

/**
 * The crypto simulator on the Rust core (native/s3x-core/src/crypto.rs, a line-by-line port of crypto-sim.ts): the
 * series go into the core once, with their indicators kept there, and each strategy is played inside WebAssembly. Same
 * trades as the TypeScript `simulate` — crypto-core.test.ts plays generated markets of every kind through both.
 * No core (or a core without the simulator) → null, and the caller plays it in TypeScript.
 */

const G = 14;
const TRADE = 7;
const FAMS: readonly CFamily[] = ['trend', 'breakout', 'meanrev', 'momentum', 'squeeze', 'pullback', 'any'];
const REASONS = ['стоп', 'трейл', 'цель', 'время', 'открыта'] as const;

type CryptoCore = Required<Pick<CoreExports, 'crypto_load' | 'crypto_sim' | 'crypto_clear'>> & CoreExports;

/** A genome as the core reads it (the G_* indexes of crypto.rs). */
export function encodeGenome(g: CGenome): number[] {
  const v = new Array<number>(G).fill(0);
  v[0] = g.side === 'long' ? 1 : 0;
  v[1] = FAMS.indexOf(g.fam);
  v[2] = g.a;
  v[3] = g.b;
  v[4] = g.btc;
  v[5] = g.vol;
  v[6] = g.session;
  v[7] = g.tp;
  v[8] = g.sl;
  v[9] = g.trail;
  v[10] = g.hold;
  v[11] = g.atr ?? 0;
  v[12] = g.fund ?? 0;
  return v;
}

/** The series as numbers: per series its length, whether it has funding, then t, o, h, l, c, v (and the funding). */
export function packSeries(all: readonly Series[]): Float64Array {
  const size = all.reduce((n, s) => n + 2 + s.t.length * (s.fund ? 7 : 6), 0);
  const buf = new Float64Array(Math.max(1, size));
  let at = 0;
  for (const s of all) {
    buf[at++] = s.t.length;
    buf[at++] = s.fund ? 1 : 0;
    for (const x of [s.t, s.o, s.h, s.l, s.c, s.v, ...(s.fund ? [s.fund] : [])]) {
      buf.set(x, at);
      at += x.length;
    }
  }
  return buf;
}

/** the series the core holds now: the very objects, so a reload after a new candle is noticed */
let loaded: readonly Series[] | null = null;
/** the core failed once on these series: the TypeScript path from then on (until a new load) */
let broken = false;

function ready(x: CryptoCore, all: readonly Series[]): boolean {
  if (loaded && loaded.length === all.length && loaded.every((s, i) => s === all[i])) return !broken;
  const data = packSeries(all);
  x.crypto_load(put(x, data), data.length, all.findIndex((s) => s.pair === 'BTCUSDT'));
  loaded = [...all];
  broken = false;
  return true;
}

/** Every trade of the genome from `from` on, played on the core; null when there is no core for it. */
export function simulateCore(g: CGenome, all: readonly Series[], from = 0): CTrade[] | null {
  const x = core();
  if (!x?.crypto_sim || !x.crypto_load || !all.length) return null;
  try {
    if (!ready(x as CryptoCore, all)) return null;
    const n = x.crypto_sim(put(x, encodeGenome(g)), from, CRYPTO.hour, CRYPTO.costPct);
    const r = out(x, n);
    const trades: CTrade[] = [];
    for (let k = 0; k + TRADE <= r.length; k += TRADE) {
      const open = r[k + 6] === 4;
      trades.push({
        pair: all[r[k]!]!.pair,
        side: g.side,
        entryT: r[k + 1]!,
        entry: r[k + 2]!,
        exitT: open ? null : r[k + 3]!,
        exit: open ? null : r[k + 4]!,
        ret: open ? null : r[k + 5]!,
        reason: REASONS[r[k + 6]!]!,
      });
    }
    return trades;
  } catch {
    // a trap in the core: these series are played in TypeScript, nothing is lost but speed
    broken = true;
    return null;
  }
}

/** For tests: forget what the core holds. */
export function resetCryptoCore(): void {
  core()?.crypto_clear?.();
  loaded = null;
  broken = false;
}
