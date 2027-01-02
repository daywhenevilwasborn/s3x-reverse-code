import { Breather } from '@main/core/breathe';
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import { luckBar, pctStats } from './lab';
import { CRYPTO, PAIRS, READY_PAIRS } from './crypto-config';
import { CDEMO, cryptoDemoByStrategy } from './crypto-demo';
import { type Series, loadSeries, warmSeries } from './crypto-data';
import { type CGenome, randomCGenome, crossC, mutateC, cGenomeId, cName } from './crypto-genome';
import { dayZ, marked, simulate, judgeC, twinMean } from './crypto-sim';

/**
 * «Крипта»: learning to trade the big coins too, not only memecoins. The big coins, where the edges are thin and the costs bite: a lab of its own,
 * apart from the memecoin one and touching none of its traders.
 *
 * Data: hourly candles of 12 large pairs from Binance's open market data (data-api.binance.vision, no key), two years
 * back, then every new hour. Strategies: trend (a fast average crossing a slow one), breakout (the close beyond the
 * last N hours' range), mean reversion (RSI stretched), momentum (the move of the last N hours past a threshold) —
 * long or short, with filters (BTC above or below its 200-hour average, a volume spike, a session), exits by take
 * profit, stop, trailing stop and time. Every trade pays 0.3 % (0.1 % a side and slippage). Shorts are counted as on a
 * perpetual without funding — they are learning trades, not orders.
 *
 * The honest gate, as in the memecoin lab: learned on the older 70 % of the history, it must also earn on the newer
 * 30 % it never saw; then it trades forward on new candles with rules fixed before those candles existed, and only a
 * forward result above the luck bar (the best of N pure-luck strategies) lets it near the demo account.
 */

const TRIED_KEY = 'pulse.crypto.tried';
const WAITS = 'прошла историю, ждёт места среди учебных';

/** The places of the learners: how many are free, and whether one more of this side and kind may have one. */
class Places {
  private readonly taken = new Map<string, number>();
  private all = 0;

  fits(g: CGenome): boolean {
    const sh = CRYPTO.shadow;
    return this.all < sh.max && this.of(g.side) < sh.sideMax && this.of(kinOf(g)) < sh.kinMax;
  }
  take(g: CGenome): void {
    this.all += 1;
    for (const key of [g.side, kinOf(g)]) this.taken.set(key, this.of(key) + 1);
  }
  private of(key: string): number {
    return this.taken.get(key) ?? 0;
  }
}
const kinOf = (g: CGenome): string => `${g.fam} ${g.side} ${g.a} ${g.b}`;

/**
 * Seats the learners: the admitted first, then those with the most forward trades. One over the limits goes back to
 * wait, and its forward record begins anew when its turn comes. The fall of BTC had filled the places with shorts.
 */
export function seat(db: Db, at: string): Places {
  const places = new Places();
  const rows = db.prepare("SELECT id, genome, status FROM pulse_crypto_lab WHERE status IN ('admitted', 'shadow') ORDER BY status = 'shadow', fwd_n DESC, score DESC").all() as { id: string; genome: string; status: string }[];
  const back = db.prepare("UPDATE pulse_crypto_lab SET status = 'tried', shadow_at = NULL, fwd_n = 0, fwd_mean = NULL, fwd_z = NULL, fwd_sum = NULL, fwd_twin = NULL, why = ?, judged_at = ? WHERE id = ?");
  const forget = db.prepare('DELETE FROM pulse_crypto_trades WHERE strategy = ?');
  db.transaction(() => {
    for (const r of rows) {
      const g = JSON.parse(r.genome) as CGenome;
      if (r.status === 'admitted' || places.fits(g)) places.take(g);
      else {
        back.run(WAITS, at, r.id);
        forget.run(r.id);
      }
    }
  })();
  return places;
}
const count = (db: Db, st: string) => (db.prepare('SELECT COUNT(*) AS n FROM pulse_crypto_lab WHERE status = ?').get(st) as { n: number }).n;

/** One step of the search: new strategies (random, or a change of a good one) judged on the history. */
export async function cryptoLabStep(ctx: AppContext, rnd: () => number = Math.random): Promise<{ tried: number; shadow: number }> {
  const db = ctx.db;
  const nowMs = ctx.clock.now().getTime();
  // judged on the pairs whose history is whole and fresh; while most still fill (about an hour after new pairs come),
  // the search waits — and a pair the exchange let go does not stop it (23.12: one stale pair would have stopped it for good)
  const all = (await warmSeries(db)).filter((x) => x.t[x.t.length - 1]! >= nowMs - 4 * CRYPTO.hour);
  if (all.length < READY_PAIRS) return { tried: 0, shadow: 0 };
  const at = nowIso(ctx.clock);
  // parents from both sides of the market, else a long fall of BTC breeds nothing but shorts
  const bestOf = db.prepare("SELECT genome FROM pulse_crypto_lab WHERE score IS NOT NULL AND json_extract(genome, '$.side') = ? ORDER BY score DESC LIMIT 20");
  const best = [...bestOf.all('long'), ...bestOf.all('short')] as { genome: string }[];
  const known = db.prepare('SELECT 1 FROM pulse_crypto_lab WHERE id = ?');
  const ins = db.prepare(
    'INSERT INTO pulse_crypto_lab (id, name, genome, status, is_n, is_mean, is_z, oos_n, oos_mean, oos_z, oos_twin, score, shadow_at, created_at, judged_at, why) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  let tried = 0,
    shadow = 0;
  const places = seat(db, at);
  seatWaiting(); // those that passed before go first
  // the budget counts the search's own time only: between strategies the rest of REVERSE gets a turn every ~30 ms
  // (the search held REVERSE for 0.8–1.4 s every two minutes — the window and the jobs stood)
  const air = new Breather();
  while (air.own() < CRYPTO.budgetMs && tried < 100) {
    await air.breathe();
    const parent = () => JSON.parse(best[Math.floor(rnd() * best.length)]!.genome) as CGenome;
    const roll = rnd();
    const g = best.length >= 2 && roll < 0.15 ? crossC(parent(), parent()) : best.length && roll < 0.55 ? mutateC(parent(), rnd) : randomCGenome(rnd);
    const id = cGenomeId(g);
    if (known.get(id)) continue;
    const j = judgeC(g, all);
    tried++;
    const toShadow = j.passes && places.fits(g);
    if (toShadow) {
      places.take(g);
      shadow++;
    }
    const why = toShadow
      ? `история: ${j.is.n} сделок, ${j.is.mean}% в среднем (${j.is.z} ст. ош.); на новых 30 %: ${j.oos.n}, ${j.oos.mean}% (${j.oos.z}), рынок в те же часы ${j.oosTwin ?? '—'}%; в плюсе ${j.folds} из 4 четвертей и на ${Math.round(j.breadth * 100)}% монет — учебные сделки вперёд`
      : j.passes
        ? WAITS
        : '';
    ins.run(id, cName(g), JSON.stringify(g), toShadow ? 'shadow' : 'tried', j.is.n, j.is.mean, j.is.z, j.oos.n, j.oos.mean, j.oos.z, j.oosTwin, j.score, toShadow ? nowMs : null, at, at, why);
  }
  ctx.state.set(TRIED_KEY, String(Number(ctx.state.get(TRIED_KEY) ?? '0') + tried));
  // forget the weakest tried ones; the strong stay as parents
  const n = count(db, 'tried');
  if (n > CRYPTO.keepTried) db.prepare("DELETE FROM pulse_crypto_lab WHERE id IN (SELECT id FROM pulse_crypto_lab WHERE status = 'tried' ORDER BY score ASC LIMIT ?)").run(n - CRYPTO.keepTried);
  return { tried, shadow };

  function seatWaiting(): void {
    const waiting = db.prepare("SELECT id, genome FROM pulse_crypto_lab WHERE status = 'tried' AND why = ? ORDER BY score DESC").all(WAITS) as { id: string; genome: string }[];
    const sit = db.prepare("UPDATE pulse_crypto_lab SET status = 'shadow', shadow_at = ?, why = 'прошла историю — учебные сделки вперёд', judged_at = ? WHERE id = ?");
    for (const w of waiting) {
      const g = JSON.parse(w.genome) as CGenome;
      if (!places.fits(g)) continue;
      places.take(g);
      sit.run(nowMs, at, w.id);
      shadow++;
    }
  }
}

/**
 * Learning trades: each candidate's trades on the candles that came after it was fixed (shadow_at), worked out again
 * from the candles each time — the same rules give the same trades, so a restart or a gap loses nothing and invents
 * nothing. Then the ladder: above the luck bar after 30 forward trades → admitted; in the minus, or plainly unable to
 * reach the bar, → dropped.
 */
export function cryptoForward(ctx: AppContext): string[] {
  const db = ctx.db;
  const all = loadSeries(db);
  const out: string[] = [];
  if (!all.length) return out;
  const at = nowIso(ctx.clock);
  const rows = db.prepare("SELECT id, name, genome, status, shadow_at FROM pulse_crypto_lab WHERE status IN ('shadow', 'admitted')").all() as {
    id: string;
    name: string;
    genome: string;
    status: string;
    shadow_at: number;
  }[];

  const bar = luckBar(Math.max(2, rows.length + count(db, 'dropped')));
  const demo = cryptoDemoByStrategy(db);
  const del = db.prepare('DELETE FROM pulse_crypto_trades WHERE strategy = ?');
  const ins = db.prepare('INSERT OR REPLACE INTO pulse_crypto_trades (strategy, pair, side, entry_t, entry, exit_t, exit, ret, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const r of rows) {
    const genome = JSON.parse(r.genome) as CGenome;
    const trades = simulate(genome, all, r.shadow_at);
    db.transaction(() => {
      del.run(r.id);
      for (const x of trades) ins.run(r.id, x.pair, x.side, x.entryT, x.entry, x.exitT, x.exit, x.ret, x.reason);
    })();
    // how many are closed is the experience; what they earn is counted with the open ones at the last price
    const xs = marked(trades, all);
    const st = { ...pctStats(xs.map((x) => x.ret)), n: trades.filter((x) => x.ret !== null).length, z: dayZ(xs, Math.ceil(genome.hold / 24)) };
    // the market's twin over the same hours: a plus that any entry on that side got is the market's, not the strategy's
    const twin = twinMean(genome, all, r.shadow_at);
    db.prepare('UPDATE pulse_crypto_lab SET fwd_n = ?, fwd_mean = ?, fwd_z = ?, fwd_sum = ?, fwd_twin = ? WHERE id = ?').run(st.n, st.mean, st.z, st.sum, twin, r.id);
    const z = st.z ?? 0;
    const edge = (st.mean ?? 0) - (twin ?? 0);
    const set = (status: string, why: string, line: string) => {
      db.prepare('UPDATE pulse_crypto_lab SET status = ?, why = ?, judged_at = ? WHERE id = ?').run(status, why, at, r.id);
      out.push(line);
    };
    if (r.status === 'shadow') {
      if (st.n >= CRYPTO.admit.minFwd && (st.mean ?? 0) > 0 && z >= bar && edge > 0) {
        set('admitted', `вперёд: ${st.n} учебных сделок, ${st.mean}% в среднем (рынок ${twin ?? '—'}%), ${z} ст. ош. ≥ планки ${bar}`, `крипта: допущена — ${r.name}`);
      } else if (st.n >= CRYPTO.admit.minFwd && (st.mean ?? 0) <= 0) set('dropped', `вперёд в минус: ${st.n} сделок, ${st.mean}% в среднем`, `крипта: отброшена — ${r.name}`);
      else if (st.n >= 15 && z <= -2) set('dropped', `вперёд уверенно в минус: ${st.n} сделок, ${z} ст. ош.`, `крипта: отброшена — ${r.name}`);
      else if (st.n >= 60 && z * Math.sqrt(CRYPTO.giveUpFwd / st.n) < bar - 1)
        set(
          'dropped',
          `не дотянется до планки ${bar}: при том же темпе к ${CRYPTO.giveUpFwd} сделкам было бы ${Math.round(z * Math.sqrt(CRYPTO.giveUpFwd / st.n) * 100) / 100}`,
          `крипта: отброшена — ${r.name}`,
        );
      else if (st.n >= CRYPTO.giveUpFwd) set('dropped', `за ${st.n} учебных сделок не поднялась выше планки удачи`, `крипта: отброшена — ${r.name}`);
    } else if (st.n >= CRYPTO.admit.minFwd && ((st.mean ?? 0) <= 0 || z < 1)) {
      set('shadow', `вперёд перестала держать плюс: с открытыми сделками ${st.mean}% в среднем, ${z} ст. ош. — снята, учится дальше`, `крипта: снята с допуска — ${r.name}`);
    } else if (r.status === 'admitted' && st.n >= CRYPTO.admit.minFwd && edge <= 0) {
      set('shadow', `вперёд не лучше рынка: ${st.mean}% против ${twin}% у входа в любой час — снята, учится дальше`, `крипта: снята с допуска — ${r.name}`);
    }
    // the demo account is the real test: live prices, fees, slippage and funding
    const d = demo.get(r.id);
    if (r.status === 'admitted' && d && d.n >= CDEMO.dropAfter && d.sumUsd < 0) {
      set('dropped', `на демо-счёте в минус: ${d.n} сделок, ${d.sumUsd.toFixed(2)} $ (живые цены, комиссии, проскальзывание и фандинг съели учебный плюс)`, `крипта: снята с демо-счёта и отброшена — ${r.name}`);
    }
  }

  return out;
}

// ── the board ───────────────────────────────────────────────────────────────

/** The correlation of hourly log returns over the last `n` hours for every two pairs (aligned by time). */
export function correlations(all: Series[], n: number): { a: string; b: string; r: number }[] {
  const rets = new Map<string, Map<number, number>>();
  for (const s of all) {
    const m = new Map<number, number>();
    for (let i = Math.max(1, s.t.length - n); i < s.t.length; i++) m.set(s.t[i]!, Math.log(s.c[i]! / s.c[i - 1]!));
    rets.set(s.pair, m);
  }
  const out: { a: string; b: string; r: number }[] = [];
  const pairs = [...rets.keys()];
  for (let x = 0; x < pairs.length; x++)
    for (let y = x + 1; y < pairs.length; y++) {
      const A = rets.get(pairs[x]!)!,
        B = rets.get(pairs[y]!)!;
      let n0 = 0,
        sa = 0,
        sb = 0,
        saa = 0,
        sbb = 0,
        sab = 0;
      for (const [t, a] of A) {
        const b = B.get(t);
        if (b === undefined) continue;
        n0++;
        sa += a;
        sb += b;
        saa += a * a;
        sbb += b * b;
        sab += a * b;
      }
      if (n0 < 48) continue;
      const cov = sab / n0 - (sa / n0) * (sb / n0),
        va = saa / n0 - (sa / n0) ** 2,
        vb = sbb / n0 - (sb / n0) ** 2;
      if (va > 0 && vb > 0) out.push({ a: pairs[x]!, b: pairs[y]!, r: Math.round((cov / Math.sqrt(va * vb)) * 100) / 100 });
    }
  return out;
}

export interface CryptoBoard {
  pairs: {
    pair: string;
    candles: number;
    from: string | null;
    to: string | null;
    last: number | null;
    change24: number | null;
  }[];
  tried: number;
  counts: Record<'tried' | 'shadow' | 'admitted' | 'dropped', number>;
  bar: number;
  strategies: {
    id: string;
    name: string;
    status: string;
    isN: number | null;
    isMean: number | null;
    isZ: number | null;
    oosN: number | null;
    oosMean: number | null;
    oosZ: number | null;
    fwdN: number;
    fwdMean: number | null;
    fwdZ: number | null;
    /** the market's twin on the newer 30 % and forward (crypto-sim.ts marketTwin) */
    oosTwin: number | null;
    fwdTwin: number | null;
    why: string;
  }[];
  /** who moves together: the correlation of hourly returns over the last 30 days, the pairs above 0.5 */
  links: { a: string; b: string; r: number }[];
  /** funding in force now, % per 8 h */
  funding: Record<string, number | null>;
  trades: {
    strategy: string;
    name: string;
    pair: string;
    side: string;
    entryT: number;
    exitT: number | null;
    ret: number | null;
    reason: string | null;
  }[];
  open: number;
}

export function cryptoBoard(ctx: AppContext): CryptoBoard {
  const db = ctx.db;
  const pairs = PAIRS.map((pair) => {
    const r = db.prepare('SELECT COUNT(*) AS n, MIN(t) AS a, MAX(t) AS b FROM pulse_bars WHERE pair = ?').get(pair) as { n: number; a: number | null; b: number | null };
    const last = r.b === null ? null : (db.prepare('SELECT c FROM pulse_bars WHERE pair = ? AND t = ?').get(pair, r.b) as { c: number }).c;
    const day = r.b === null ? null : ((db.prepare('SELECT c FROM pulse_bars WHERE pair = ? AND t = ?').get(pair, r.b - 24 * CRYPTO.hour) as { c: number } | undefined)?.c ?? null);
    return {
      pair,
      candles: r.n,
      from: r.a === null ? null : new Date(r.a).toISOString().slice(0, 10),
      to: r.b === null ? null : new Date(r.b).toISOString().slice(0, 16).replace('T', ' '),
      last,
      change24: last !== null && day ? Math.round((last / day - 1) * 1000) / 10 : null,
    };
  });
  const counts = {
    tried: count(db, 'tried'),
    shadow: count(db, 'shadow'),
    admitted: count(db, 'admitted'),
    dropped: count(db, 'dropped'),
  };
  const strategies = db
    .prepare(
      "SELECT id, name, status, is_n AS isN, is_mean AS isMean, is_z AS isZ, oos_n AS oosN, oos_mean AS oosMean, oos_z AS oosZ, fwd_n AS fwdN, fwd_mean AS fwdMean, fwd_z AS fwdZ, oos_twin AS oosTwin, fwd_twin AS fwdTwin, why FROM pulse_crypto_lab ORDER BY CASE status WHEN 'admitted' THEN 0 WHEN 'shadow' THEN 1 WHEN 'tried' THEN 2 ELSE 3 END, COALESCE(fwd_z, -9) DESC, score DESC LIMIT 60",
    )
    .all() as CryptoBoard['strategies'];
  const trades = db
    .prepare(
      'SELECT t.strategy, l.name, t.pair, t.side, t.entry_t AS entryT, t.exit_t AS exitT, t.ret, t.reason FROM pulse_crypto_trades t JOIN pulse_crypto_lab l ON l.id = t.strategy ORDER BY COALESCE(t.exit_t, t.entry_t) DESC LIMIT 40',
    )
    .all() as CryptoBoard['trades'];
  const open = (db.prepare('SELECT COUNT(*) AS n FROM pulse_crypto_trades WHERE ret IS NULL').get() as { n: number }).n;
  const all = loadSeries(db);
  const links = correlations(all, 720).filter((x) => x.r >= 0.5);
  const funding = Object.fromEntries(
    PAIRS.map((p) => [p, (db.prepare('SELECT rate FROM pulse_funding WHERE pair = ? ORDER BY t DESC LIMIT 1').get(p) as { rate: number } | undefined)?.rate ?? null]),
  );
  return {
    pairs,
    links,
    funding,
    tried: Number(ctx.state.get(TRIED_KEY) ?? '0'),
    counts,
    bar: luckBar(Math.max(2, counts.shadow + counts.admitted + counts.dropped)),
    strategies,
    trades,
    open,
  };
}
