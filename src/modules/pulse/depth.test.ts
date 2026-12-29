import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { collectDepth, DEPTH, depthCheck, depthLive, depthMap, foldBook, roundStep, tradeReplay, wallsOf, type DepthFrame } from './depth';

let app: TestApp | undefined;
afterEach(() => {
  app?.close();
  app = undefined;
});
const M = 60_000;
const H = 60 * M;

describe('the depth map', () => {
  it('folds a book into round price steps, in dollars, and says which side is heavier', () => {
    expect([14.4, 0.0009, 5.1, 3].map(roundStep).map((x) => Number(x.toPrecision(3)))).toEqual([10, 0.0005, 5, 2]);
    const f = foldBook({ bids: [['99.99', '10'], ['99.50', '20'], ['90', '500']], asks: [['100.01', '10'], ['100.60', '5']] }, 7)!;
    expect(f.mid).toBeCloseTo(100, 9);
    expect(f.step).toBeCloseTo(0.02, 9);
    const at = (p: number) => f.bins[Math.floor((p - f.lo) / f.step + 1e-6)];
    expect(at(99.505)).toBe(1990);
    // 90 is outside the map: neither drawn nor weighed
    expect(f.bins.reduce((a, x) => a + x, 0)).toBe(Math.round(999.9) + 1990 + Math.round(1000.1) + 503);
    expect(f.lean).toBeCloseTo((2989.9 - 1503.1) / 4493, 3);
    expect(f.reach).toBeCloseTo(0.006, 5);
    expect(foldBook({ bids: [], asks: [['1', '1']] }, 0)).toBeNull();
    expect(foldBook(null, 0)).toBeNull();
  });

  it('a wall is a heap far above the usual step; its age stops where it was not there', () => {
    const frame = (i: number, wall: number): DepthFrame => {
      const bins = new Array<number>(30).fill(100);
      bins[5] = wall;
      return { at: i * M, mid: 100, step: 0.1, lo: 98.5, bins, lean: 0 };
    };
    // stands at 99.05 since the third record
    const walls = wallsOf([frame(0, 5000), frame(1, 100), frame(2, 4000), frame(3, 5000), frame(4, 5000)]);
    expect(walls).toHaveLength(1);
    expect(walls[0]).toMatchObject({ side: 'bid', usd: 5000, minutes: 2 });
    expect(walls[0]!.price).toBeCloseTo(99.05, 6);
    expect(wallsOf([frame(0, 5000)])[0]!.minutes).toBeNull();
    expect(wallsOf([])).toEqual([]);
  });

  it('the check counts separate cases only, skips the gaps and keeps silent until there are enough', () => {
    const rows = (n: number, lean: (i: number) => number, mid: (i: number) => number, gap = 1) => Array.from({ length: n }, (_, i) => ({ pair: 'X', at: i * gap * M, mid: mid(i), lean: lean(i) }));
    // an hour of minutes leaning to the bids: 15-minute cases that do not overlap, not 45
    const hour = depthCheck(rows(61, () => 0.5, () => 100));
    expect(hour.bids.n).toBe(4);
    expect(hour.z).toBeNull();
    // records an hour apart: nothing is a quarter of an hour
    expect(depthCheck(rows(50, () => 0.5, () => 100, 60)).bids.n).toBe(0);
    // too little lean is no case
    expect(depthCheck(rows(61, () => DEPTH.lean / 2, () => 100)).bids.n).toBe(0);
    // a market that does follow the lean is noticed
    let price = 100;
    const follows = depthCheck(rows(15 * 260, (i) => (Math.floor(i / 15) % 2 ? 0.5 : -0.5), (i) => (price *= 1 + (Math.floor((i - 1) / 15) % 2 ? 1 : -1) * 1e-4 * (1 + (i % 7) / 10))));
    expect(follows.z!).toBeGreaterThan(5);
    expect(follows.bids.mean).toBeGreaterThan(0);
    expect(follows.asks.mean).toBeLessThan(0);
  });

  it('collects a minute, reads the live book and trades once, and keeps the steps two days', async () => {
    let books = 0;
    app = createTestApp();
    app.http.handler = (url) => {
      const u = String(url);
      if (u.includes('/depth')) {
        books += 1;
        return Response.json({ bids: [['100', '10'], ['98', '1']], asks: [['100.2', '30'], ['102.5', '1']] });
      }
      if (u.includes('/aggTrades')) return Response.json([{ a: 5, p: '100', q: '2', T: 1, m: true }]);
      return new Response('', { status: 404 });
    };
    expect(await collectDepth(app.ctx)).toBe(3);
    const map = depthMap(app.ctx, 'BTCUSDT', 1);
    expect(map.frames).toHaveLength(1);
    expect(map.frames[0]!.lean).toBeLessThan(0);
    const before = books;
    const [a, b] = await Promise.all([depthLive(app.ctx, 'BTCUSDT'), depthLive(app.ctx, 'BTCUSDT')]);
    expect(books).toBe(before + 1);
    expect(a).toBe(b);
    expect(a.trades).toEqual([{ id: 5, at: 1, price: 100, usd: 200, side: 'sell' }]);
    expect(() => depthMap(app!.ctx, 'NOPEUSDT', 1)).toThrow();
    app.ctx.db.prepare('UPDATE pulse_depth SET at = at - ?').run(DEPTH.keepBinsMs + M);
    await collectDepth(app.ctx);
    expect(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM pulse_depth WHERE bins IS NULL').get()).toEqual({ n: 3 });
    expect(depthMap(app.ctx, 'BTCUSDT', 48).frames).toHaveLength(1);
  });

  it('a trade on its candles: the spot candles in the contract’s price, the furthest for and against', () => {
    app = createTestApp();
    const db = app.ctx.db;
    const t0 = 100 * H;
    const bar = db.prepare('INSERT INTO pulse_bars (pair, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, 1)');
    bar.run('PEPEUSDT', t0 - H, 0.000004, 0.000009, 0.000001, 0.000004);
    bar.run('PEPEUSDT', t0, 0.000004, 0.0000042, 0.0000036, 0.0000038);
    db.prepare(
      `INSERT INTO pulse_crypto_paper (id, strategy, name, pair, side, hour_t, opened_at, entry, ref, qty, size_usd, stop0, target, peak, hold_until, marked_at, last, funded_to)
       VALUES (1, 's', 'n', 'PEPEUSDT', 'short', ?, ?, 0.004, 0.004, 1, 100, 0.0045, 0.0035, 0.004, ?, ?, 0.004, ?)`,
    ).run(t0, t0, t0 + 48 * H, t0, t0);
    const r = tradeReplay(db, 1);
    expect(r.bars).toHaveLength(2);
    expect(r.bars[1]!.o).toBeCloseTo(0.004, 9);
    expect(r.best).toBeCloseTo(10, 6);
    expect(r.worst).toBeCloseTo(-5, 6);
    expect(() => tradeReplay(db, 2)).toThrow();
  });
});
