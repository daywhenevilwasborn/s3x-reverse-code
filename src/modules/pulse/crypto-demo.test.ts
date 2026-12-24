import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { cryptoForward } from './crypto';
import { forgetCryptoCache, type Candle } from './crypto-data';
import { CDEMO, closeResult, cryptoDemoBoard, cryptoDemoStep, levelsOf, walkPosition } from './crypto-demo';
import type { CGenome } from './crypto-genome';

let app: TestApp;
afterEach(() => {
  app?.close();
  forgetCryptoCache();
});

const H = 3_600_000;
const M = 60_000;
const G = (x: Partial<CGenome>): CGenome => ({ fam: 'trend', side: 'long', a: 8, b: 26, btc: 0, vol: 0, session: -1, tp: 0, sl: 5, trail: 0, hold: 24, ...x });
const minute = (t: number, o: number, h: number, l: number, c: number): Candle => ({ t, o, h, l, c, v: 1 });

describe('the crypto demo account', () => {
  it('watches a position on minutes: the time, then the stop (the worse first), then the target; the trail follows', () => {
    const far = 10 * H;
    const long = { side: 'long' as const, ...levelsOf(G({ tp: 4, sl: 2 }), 100, 0), trail: 0, peak: 100, hold_until: far };
    expect(long).toMatchObject({ stop0: 98, target: 104 });
    // the target in the second minute, at the level (the minute opened below it)
    const w = walkPosition(long, [minute(0, 100, 101, 99.5, 100.5), minute(M, 100.5, 104.5, 100, 104)]);
    expect(w.exit).toEqual({ t: 2 * M, level: 104, reason: 'цель' });
    // both levels inside one minute: the stop
    expect(walkPosition(long, [minute(0, 100, 105, 97, 101)]).exit).toMatchObject({ level: 98, reason: 'стоп' });
    // a gap through the stop fills at the open, not at the level
    expect(walkPosition(long, [minute(0, 96, 96.5, 95, 96)]).exit).toMatchObject({ level: 96, reason: 'стоп' });
    // a short with a 2 % trail: the price falls to 95, then comes back through 96.9
    const short = { side: 'short' as const, ...levelsOf(G({ side: 'short', sl: 3 }), 100, 0), trail: 2, peak: 100, hold_until: far };
    const s = walkPosition(short, [minute(0, 100, 100, 95, 95.5), minute(M, 95.5, 97.5, 95.2, 97)]);
    expect(s.exit!.reason).toBe('трейл');
    expect(s.exit!.level).toBeCloseTo(96.9, 6);
    // the time: the minute the hold ends opens the exit
    expect(walkPosition({ ...long, hold_until: 2 * M }, [minute(0, 100, 101, 99, 100), minute(M, 100, 101, 99, 100.5), minute(2 * M, 100.7, 101, 99, 100)]).exit).toEqual({
      t: 2 * M,
      level: 100.7,
      reason: 'время',
    });
    // nothing hit: marked up to the last minute
    expect(walkPosition(long, [minute(0, 100, 101, 99, 100.2)])).toMatchObject({ exit: null, last: 100.2, markedTo: M, peak: 101 });
    // the stop in ATRs, the target twice as far
    expect(levelsOf(G({ side: 'short', atr: 2, tp: 5 }), 100, 1.5)).toEqual({ stop0: 103, target: 94 });
  });

  it('a closed trade pays the fee both ways and carries its funding', () => {
    const r = closeResult({ side: 'long', entry: 100, qty: 1, size_usd: 100, funding_usd: -0.1 }, 104);
    expect(r.feeUsd).toBeCloseTo(100 * 0.0005 + 104 * 0.0005, 9);
    expect(r.pnlUsd).toBeCloseTo(4 - r.feeUsd - 0.1, 9);
    expect(r.pnlPct).toBeCloseTo(r.pnlUsd, 9);
  });

  it('an admitted strategy opens at the price of the moment, closes on the minutes, and its funding counts (23.12)', async () => {
    app = createTestApp({ now: '2026-12-23T12:10:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const now = app.ctx.clock.now().getTime();
    const hour0 = Date.parse('2026-12-23T12:00:00Z');
    // 400 closed hours of BTC up to the one that ended at 12:00
    const put = db.prepare('INSERT INTO pulse_bars (pair, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (let i = 400; i >= 1; i--) put.run('BTCUSDT', hour0 - i * H, 50_000, 50_100, 49_900, 50_000, 1_000);
    // the market's twin: a short at every hour, 2 % target, 3 % stop
    const g = G({ fam: 'any', side: 'short', a: 0, b: 0, tp: 2, sl: 3, hold: 12 });
    db.prepare("INSERT INTO pulse_crypto_lab (id, name, genome, status, fwd_n, created_at) VALUES ('c1', 'Рынок · шорт', ?, 'admitted', 0, '2026-12-01')").run(JSON.stringify(g));
    let minutes: unknown[][] = [];
    const seen: string[] = [];
    app.http.handler = (url) => {
      seen.push(url);
      if (url.includes('/ticker/price')) return Response.json({ symbol: 'BTCUSDT', price: '50000' });
      if (url.includes('/klines')) return Response.json(minutes);
      return new Response('no', { status: 404 });
    };

    const a = await cryptoDemoStep(app.ctx);
    expect(a.opened).toHaveLength(1);
    expect(a.opened[0]).toContain('шорт BTC');
    const p = db.prepare('SELECT * FROM pulse_crypto_paper').get() as { entry: number; ref: number; size_usd: number; stop0: number; target: number; hold_until: number; fee_usd: number };
    // a short sells: the fill is below the price of the moment
    expect(p.ref).toBe(50_000);
    expect(p.entry).toBeCloseTo(50_000 * (1 - CDEMO.slipPct / 100), 6);
    expect(p.size_usd).toBe(CDEMO.startUsd * CDEMO.share);
    expect(p.stop0).toBeCloseTo(51_500, 6);
    expect(p.target).toBeCloseTo(49_000, 6);
    expect(p.hold_until).toBe(hour0 + 12 * H);
    // the same signal again: no second position on the pair
    expect((await cryptoDemoStep(app.ctx)).opened).toHaveLength(0);

    // twenty minutes on: a funding settlement at 12:12 (the shorts receive), and the target hit at 12:15
    db.prepare("INSERT INTO pulse_funding (pair, t, rate) VALUES ('BTCUSDT', ?, 0.01)").run(now + 2 * M);
    app.clock.set(new Date(now + 20 * M));
    const k = (t: number, o: number, h: number, l: number, c: number) => [t, String(o), String(h), String(l), String(c), '1', t + M - 1, '1'];
    minutes = [k(now, 50_000, 50_050, 49_800, 49_900), k(now + 5 * M, 49_500, 49_600, 48_900, 49_100), k(now + 6 * M, 49_100, 49_200, 48_800, 48_900)];
    const b = await cryptoDemoStep(app.ctx);
    expect(b.closed).toHaveLength(1);
    expect(b.closed[0]).toContain('цель');
    expect(seen.some((u) => u.includes('fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1m'))).toBe(true);
    const c = db.prepare('SELECT * FROM pulse_crypto_paper').get() as { status: string; exit: number; funding_usd: number; pnl_usd: number; reason: string; closed_at: number };
    expect(c).toMatchObject({ status: 'closed', reason: 'цель', closed_at: now + 6 * M });
    // a short buys back: the fill is above the level
    expect(c.exit).toBeCloseTo(49_000 * (1 + CDEMO.slipPct / 100), 6);
    const qty = p.size_usd / p.entry;
    expect(c.funding_usd).toBeCloseTo(qty * p.entry * 0.0001, 9);
    expect(c.pnl_usd).toBeCloseTo(qty * (p.entry - c.exit) - p.size_usd * 0.0005 - qty * c.exit * 0.0005 + c.funding_usd, 9);
    expect(c.pnl_usd).toBeGreaterThan(1.5);

    const board = cryptoDemoBoard(db);
    expect(board).toMatchObject({ closedN: 1, winRate: 100, admitted: 1 });
    expect(board.equityUsd).toBeCloseTo(CDEMO.startUsd + c.pnl_usd, 9);
    expect(board.closed[0]).toMatchObject({ pair: 'BTCUSDT', side: 'short', reason: 'цель' });
  });

  it('the drawdown, the curve and the «one bet» note count the open positions (24.12)', async () => {
    app = createTestApp({ now: '2026-12-24T12:10:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const now = app.ctx.clock.now().getTime();
    const ins = db.prepare(
      "INSERT INTO pulse_crypto_paper (strategy, name, pair, side, hour_t, opened_at, entry, ref, qty, size_usd, stop0, target, peak, hold_until, marked_at, last, funded_to) VALUES ('c1', 'Тренд · шорт', ?, 'short', 0, ?, 100, 100, 1, 100, 112, 95, 100, ?, ?, ?, ?)",
    );
    for (const pair of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']) ins.run(pair, now, now + 90 * H, now, 110, now);
    app.http.handler = () => Response.json([]);
    // three shorts, each 10 % under water: −30 of 1000
    expect(cryptoDemoBoard(db)).toMatchObject({ closedN: 0, maxDrawdownPct: 3, oneWay: { side: 'short', n: 3, of: 3 } });
    await cryptoDemoStep(app.ctx);
    app.clock.set(new Date(now + H));
    // the price comes back: the account is whole again, and the fall it lived through stays on record
    db.prepare('UPDATE pulse_crypto_paper SET last = 100').run();
    await cryptoDemoStep(app.ctx);
    const b = cryptoDemoBoard(db);
    expect(b.equityUsd).toBe(CDEMO.startUsd);
    expect(b.maxDrawdownPct).toBe(3);
    expect(b.curve.map((p) => p.equityUsd)).toEqual([970, 1000]);
    db.prepare("UPDATE pulse_crypto_paper SET side = 'long' WHERE pair = 'BTCUSDT'").run();
    expect(cryptoDemoBoard(db).oneWay).toBeNull();
  });

  it('an admitted crypto strategy that loses on the demo account is dropped: it is the real test (23.12)', () => {
    app = createTestApp({ now: '2026-12-23T12:10:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const hour0 = Date.parse('2026-12-23T12:00:00Z');
    const put = db.prepare('INSERT INTO pulse_bars (pair, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (let i = 400; i >= 1; i--) put.run('BTCUSDT', hour0 - i * H, 50_000, 50_100, 49_900, 50_000, 1_000);
    const g = G({ fam: 'any', side: 'short', a: 0, b: 0, tp: 2, sl: 3, hold: 12 });
    db.prepare("INSERT INTO pulse_crypto_lab (id, name, genome, status, fwd_n, shadow_at, created_at) VALUES ('c1', 'Рынок · шорт', ?, 'admitted', 0, ?, '2026-12-01')").run(JSON.stringify(g), hour0 - 3 * H);
    const ins = db.prepare(
      "INSERT INTO pulse_crypto_paper (strategy, name, pair, side, hour_t, opened_at, entry, ref, qty, size_usd, stop0, target, peak, hold_until, marked_at, last, funded_to, status, closed_at, exit, reason, pnl_usd, pnl_pct) VALUES ('c1', 'Рынок · шорт', 'BTCUSDT', 'short', ?, 1, 1, 1, 1, 100, 1, 1, 1, 1, 1, 1, 1, 'closed', 2, 1, 'стоп', -1, -1)",
    );
    for (let i = 0; i < CDEMO.dropAfter; i++) ins.run(i);
    cryptoForward(app.ctx);
    const r = db.prepare("SELECT status, why FROM pulse_crypto_lab WHERE id = 'c1'").get() as { status: string; why: string };
    expect(r.status).toBe('dropped');
    expect(r.why).toContain('демо-счёте в минус');
  });
});
