import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { correlations, cryptoBoard, cryptoForward, cryptoLabStep } from './crypto';
import { atrOf, dayZ, ema, judgeC, marked, rsi, simulate } from './crypto-sim';
import { cName, crossC, type CGenome } from './crypto-genome';
import { alignFunding, collectCandles, collectFunding, forgetCryptoCache, parseKlines, toSeries, type Candle } from './crypto-data';
import { PAIRS } from './crypto-config';

let app: TestApp;
afterEach(() => {
  app?.close();
  forgetCryptoCache();
});

const H = 3_600_000;
/** hourly candles: a slow climb with a wave, so trend and pullback strategies both trade */
const candles = (n: number, t0: number, drift = 0.0006, seed = 1): Candle[] => {
  let p = 100;
  let x = seed;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647);
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    p = p * (1 + drift + 0.012 * Math.sin(i / 9) + (rnd() - 0.5) * 0.01);
    return { t: t0 + i * H, o, h: Math.max(o, p) * 1.002, l: Math.min(o, p) * 0.998, c: p, v: 1000 + 500 * rnd() };
  });
};
const G = (x: Partial<CGenome>): CGenome => ({ fam: 'trend', side: 'long', a: 8, b: 26, btc: 0, vol: 0, session: -1, tp: 0, sl: 5, trail: 0, hold: 24, ...x });

describe('the big coins', () => {
  it('reads Binance hours and keeps only the closed ones', () => {
    const now = Date.parse('2026-11-30T12:30:00Z');
    const k = (t: number) => [t, '100', '110', '95', '105', '12', t + H - 1, '1260'];
    const got = parseKlines([k(now - 2 * H), k(now - H), k(now - 1000)], now);
    expect(got.map((c) => c.t)).toEqual([now - 2 * H, now - H].map((t) => t));
    expect(got[0]).toMatchObject({ o: 100, h: 110, l: 95, c: 105, v: 1260 });
  });

  it('has sound indicators', () => {
    expect([...ema(Float64Array.from([5, 5, 5, 5]), 3)]).toEqual([5, 5, 5, 5]);
    const up = rsi(Float64Array.from({ length: 40 }, (_, i) => 100 + i));
    expect(up[39]).toBe(100);
  });

  it('exits on the stop when an hour touches both the stop and the target, and every trade pays its costs', () => {
    const t0 = Date.parse('2026-01-01T00:00:00Z');
    const cs = candles(260, t0, 0.002);
    // a wild hour right after the entry: down 6 % and up 6 % within it
    const s = toSeries('BTCUSDT', cs);
    const g = G({ fam: 'momentum', a: 6, b: 1, tp: 5, sl: 3, hold: 48 });
    const first = simulate(g, [s])[0]!;
    const j = cs.findIndex((c) => c.t === first.entryT);
    cs[j] = { ...cs[j]!, h: cs[j]!.o * 1.06, l: cs[j]!.o * 0.94 };
    const again = simulate(g, [toSeries('BTCUSDT', cs)])[0]!;
    expect(again.reason).toBe('стоп');
    expect(again.ret).toBeCloseTo(-3 - 0.3, 5);
  });

  // 2400 bars per coin, learnt twice: ~3 s alone, past the default 5 s when the whole suite runs on libsql
  it('finds, fixes and trades forward: the same candles give the same learning trades after a restart', { timeout: 20_000 }, async () => {
    app = createTestApp({ now: '2026-11-30T12:00:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const now = app.ctx.clock.now().getTime();
    const ins = db.prepare('INSERT INTO pulse_bars (pair, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const n = 2400;
    PAIRS.forEach((pair, k) => {
      for (const c of candles(n, now - n * H, 0.0005, k + 3)) ins.run(pair, c.t, c.o, c.h, c.l, c.c, c.v);
    });
    // a strategy fixed 600 hours ago trades forward on the hours after that
    const g = G({});
    db.prepare("INSERT INTO pulse_crypto_lab (id, name, genome, status, shadow_at, created_at) VALUES ('c1', 'тест', ?, 'shadow', ?, '2026-11-01')").run(JSON.stringify(g), now - 600 * H);
    cryptoForward(app.ctx);
    const first = db.prepare("SELECT COUNT(*) AS n FROM pulse_crypto_trades WHERE strategy = 'c1'").get() as { n: number };
    forgetCryptoCache();
    cryptoForward(app.ctx);
    const again = db.prepare("SELECT COUNT(*) AS n FROM pulse_crypto_trades WHERE strategy = 'c1'").get() as { n: number };
    expect(first.n).toBeGreaterThan(5);
    expect(again.n).toBe(first.n);
    // every learning trade opened after the strategy was fixed
    const early = db.prepare("SELECT COUNT(*) AS n FROM pulse_crypto_trades WHERE strategy = 'c1' AND entry_t < ?").get(now - 600 * H) as { n: number };
    expect(early.n).toBe(0);

    // the search judges new strategies on the whole history and records them
    const step = await cryptoLabStep(app.ctx, (() => {
      let x = 7;
      return () => ((x = (x * 16807) % 2147483647) / 2147483647);
    })());
    expect(step.tried).toBeGreaterThan(0);
    const j = judgeC(g, PAIRS.map((p) => toSeries(p, db.prepare('SELECT t, o, h, l, c, v FROM pulse_bars WHERE pair = ? ORDER BY t').all(p) as Candle[])));
    expect(j.is.n + j.oos.n).toBeGreaterThan(0);
    const b = cryptoBoard(app.ctx);
    expect(b.pairs).toHaveLength(PAIRS.length);
    expect(b.counts.tried + b.counts.shadow + b.counts.admitted).toBeGreaterThan(0);
  });

  it('a loser still open counts at the last price: closed trades alone flatter a near target and a far stop (24.12)', () => {
    app = createTestApp({ now: '2026-11-30T12:00:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const now = app.ctx.clock.now().getTime();
    const ins = db.prepare('INSERT INTO pulse_bars (pair, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?)');
    // 30 days: BTC slides 0.1 % an hour (its shorts reach +2 % again and again), ETH climbs slowly, its shorts never close
    const n = 1000;
    for (const [pair, step] of [['BTCUSDT', -0.001], ['ETHUSDT', 0.0002]] as const) {
      let p = 1000;
      for (let i = 0; i < n; i++) {
        const o = p;
        p *= 1 + step;
        ins.run(pair, now - (n - i) * H, o, Math.max(o, p), Math.min(o, p), p, 1000);
      }
    }
    const g = G({ fam: 'any', side: 'short', a: 0, b: 0, tp: 2, sl: 40, hold: 2000 });
    const from = now - 500 * H;
    db.prepare("INSERT INTO pulse_crypto_lab (id, name, genome, status, shadow_at, created_at) VALUES ('c1', 'тест', ?, 'shadow', ?, '2026-11-01')").run(JSON.stringify(g), from);
    cryptoForward(app.ctx);
    const rows = db.prepare("SELECT ret FROM pulse_crypto_trades WHERE strategy = 'c1'").all() as { ret: number | null }[];
    const closed = rows.filter((r) => r.ret !== null).map((r) => r.ret!);
    expect(rows.length - closed.length).toBeGreaterThan(0);
    const alone = closed.reduce((a, b) => a + b, 0) / closed.length;
    const lab = db.prepare("SELECT fwd_n AS n, fwd_mean AS mean FROM pulse_crypto_lab WHERE id = 'c1'").get() as { n: number; mean: number };
    // the experience is the closed trades, the result is all of them
    expect(lab.n).toBe(closed.length);
    expect(lab.mean).toBeLessThan(alone);
    const all = (['BTCUSDT', 'ETHUSDT'] as const).map((p) => toSeries(p, db.prepare('SELECT t, o, h, l, c, v FROM pulse_bars WHERE pair = ? ORDER BY t').all(p) as Candle[]));
    const xs = marked(simulate(g, all, from), all);
    expect(xs).toHaveLength(rows.length);
    expect(Math.min(...xs.map((x) => x.ret))).toBeLessThan(-5);
  });

  it('trades held for days that opened a day apart are one piece of evidence', () => {
    const t0 = Date.parse('2026-01-01T00:00:00Z');
    const daily = Array.from({ length: 12 }, (_, k) => ({ entryT: t0 + k * 24 * H, ret: 1 + (k % 3) / 10 }));
    expect(dayZ(daily)).not.toBeNull();
    // four-day holds: three or four stretches of the market, too few to judge
    expect(dayZ(daily, 4)).toBeNull();
  });

  it('counts one market day once, stops by ATR, and knows the squeeze and the pullback (30.11 night)', () => {
    const day = Date.parse('2026-01-01T00:00:00Z');
    // 24 coins winning together on one day are one good day, not 24 proofs
    const together = Array.from({ length: 24 }, () => ({ entryT: day, ret: 1 }));
    const spread = [...together, ...Array.from({ length: 6 }, (_, k) => ({ entryT: day + (k + 1) * 86_400_000, ret: k % 2 ? 0.5 : -0.4 }))];
    expect(dayZ(together)).toBeNull();
    expect(Math.abs(dayZ(spread)!)).toBeLessThan(2);
    // the ATR stop: a quiet coin gets a tight stop, a wild one a wide one, from the same rule
    const t0 = Date.parse('2025-06-01T00:00:00Z');
    const quiet = toSeries('BTCUSDT', candles(400, t0, 0.0004, 3).map((c) => ({ ...c, h: c.c * 1.001, l: c.c * 0.999 })));
    const wild = toSeries('DOGEUSDT', candles(400, t0, 0.0004, 3).map((c) => ({ ...c, h: c.c * 1.03, l: c.c * 0.97 })));
    expect(atrOf(wild)[300]! / wild.c[300]!).toBeGreaterThan(3 * (atrOf(quiet)[300]! / quiet.c[300]!));
    const g = G({ fam: 'momentum', a: 6, b: 1, atr: 2, tp: 5, hold: 96 });
    const q = simulate(g, [quiet]).filter((x) => x.reason === 'стоп');
    const w = simulate(g, [wild]).filter((x) => x.reason === 'стоп');
    if (q.length && w.length) expect(Math.abs(w[0]!.ret!)).toBeGreaterThan(Math.abs(q[0]!.ret!));
    expect(cName(g)).toContain('стоп 2×ATR · цель 2:1');
    // the new entries trade on a waving market
    expect(simulate(G({ fam: 'pullback', a: 40, b: 100 }), [toSeries('ETHUSDT', candles(2400, t0, 0.003, 9))]).length).toBeGreaterThan(0);
    // a long calm, then a run: the squeeze sees the bands drawn tight and goes with the break
    const calm: Candle[] = Array.from({ length: 500 }, (_, k) => {
      const c = k < 400 ? 100 + 0.05 * Math.sin(k) : 100 * 1.004 ** (k - 400);
      return { t: t0 + k * H, o: c, h: c * 1.0005, l: c * 0.9995, c, v: 1000 };
    });
    expect(simulate(G({ fam: 'squeeze', a: 60, b: 0 }), [toSeries('ETHUSDT', calm)]).length).toBeGreaterThan(0);
    // crossing: the entry of one, the exit of the other
    const x = crossC(G({ fam: 'trend', a: 12, b: 50 }), G({ fam: 'breakout', a: 24, b: 0, tp: 8, sl: 3, hold: 48, atr: 3 }));
    expect(x).toMatchObject({ fam: 'trend', a: 12, b: 50, tp: 8, sl: 3, hold: 48, atr: 3 });
  });

  it('knows the funding: collected, set against each hour, a gene that waits for the crowd; and who moves together (30.11 night)', async () => {
    app = createTestApp({ now: '2026-11-30T12:00:00Z', modules: ['pulse'] });
    const now = app.ctx.clock.now().getTime();
    app.http.handler = (url) => {
      if (!url.includes('fundingRate')) return new Response('no', { status: 404 });
      const from = Number(new URL(url).searchParams.get('startTime'));
      const rows = [];
      for (let t = Math.max(from, now - 10 * 8 * H); t < now && rows.length < 1000; t += 8 * H) rows.push({ symbol: 'X', fundingTime: t, fundingRate: '0.0005', markPrice: '1' });
      return Response.json(rows);
    };
    expect(await collectFunding(app.ctx)).toBe(PAIRS.length * 10);
    // each hour carries the rate settled at or before it, in % per 8 h
    const t = Float64Array.from([0, 1, 2, 9, 30].map((h) => h * H));
    const f = alignFunding(t, [
      { t: 0, rate: 0.01 },
      { t: 8 * H, rate: 0.05 },
    ]);
    expect([...f]).toEqual([0.01, 0.01, 0.01, 0.05, NaN]);
    // the gene: enters only while the longs crowd (> 0.03 %)
    const cs = candles(600, Date.parse('2025-06-01T00:00:00Z'), 0.002, 4);
    const s = toSeries('BTCUSDT', cs);
    s.fund = Float64Array.from(cs, (_, i) => (i < 300 ? 0.01 : 0.06));
    const hot = simulate(G({ fam: 'momentum', a: 6, b: 1, fund: 1 }), [s]);
    expect(hot.length).toBeGreaterThan(0);
    expect(hot.every((x) => x.entryT >= cs[300]!.t)).toBe(true);
    expect(cName(G({ fund: 1 }))).toContain('фандинг > 0,03%');
    // two coins that move as one are linked; one that moves its own way is not
    const base = candles(800, Date.parse('2025-06-01T00:00:00Z'), 0.0003, 5);
    const twin = base.map((c) => ({ ...c, c: c.c * 2, o: c.o * 2, h: c.h * 2, l: c.l * 2 }));
    const own = candles(800, Date.parse('2025-06-01T00:00:00Z'), 0.0003, 77);
    const links = correlations([toSeries('AUSDT', base), toSeries('BUSDT', twin), toSeries('CUSDT', own)], 720);
    expect(links.find((l) => l.a === 'AUSDT' && l.b === 'BUSDT')!.r).toBeGreaterThan(0.99);
    expect(Math.abs(links.find((l) => l.a === 'AUSDT' && l.b === 'CUSDT')!.r)).toBeLessThan(0.9);
  });

  it('collects the hours of every pair, and one pair that fails does not stop the rest', async () => {
    app = createTestApp({ now: '2026-11-30T12:30:00Z', modules: ['pulse'] });
    const now = app.ctx.clock.now().getTime();
    const hour0 = Math.floor(now / H) * H;
    app.http.handler = (url) => {
      if (url.includes('symbol=DOGEUSDT')) return new Response('no', { status: 451 });
      const from = Number(new URL(url).searchParams.get('startTime'));
      const rows = [];
      for (let t = Math.max(from, hour0 - 5 * H); t < hour0 + H && rows.length < 1000; t += H) rows.push([t, '1', '2', '0.5', '1.5', '10', t + H - 1, '15']);
      return Response.json(rows);
    };
    const n = await collectCandles(app.ctx);
    // every pair but the failing one × 5 closed hours (the hour still running is skipped)
    expect(n).toBe((PAIRS.length - 1) * 5);
    const doge = app.ctx.db.prepare("SELECT COUNT(*) AS n FROM pulse_bars WHERE pair = 'DOGEUSDT'").get() as { n: number };
    expect(doge.n).toBe(0);
  });
});
