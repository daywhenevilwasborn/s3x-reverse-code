import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { pulseContract } from './contract';
import { parseQuote, statsOf } from './paper';

let app: TestApp;
afterEach(() => app?.close());

const MINT = 'Ae43oB2ho5hivbW9uLBs9YC7HLJJky9nxoy18A9fpump';
const SOL = 'So11111111111111111111111111111111111111112';

/** a pool where the token's price (in SOL) can be moved by the test; sells of a dead coin find no route */
function market(state: { solPerToken: number; dead: boolean }) {
  return (url: string): Response => {
    if (!url.includes('/quote')) return new Response('nope', { status: 404 });
    const u = new URL(url);
    const amount = Number(u.searchParams.get('amount'));
    if (u.searchParams.get('inputMint') === SOL)
      return Response.json({
        outAmount: String(Math.floor((amount / 1e9 / state.solPerToken) * 1e6)),
        priceImpactPct: '0.015',
      });
    if (state.dead)
      return Response.json(
        {
          error: 'Could not find any route',
          errorCode: 'COULD_NOT_FIND_ANY_ROUTE',
        },
        { status: 400 },
      );
    return Response.json({
      outAmount: String(Math.floor((amount / 1e6) * state.solPerToken * 1e9)),
      priceImpactPct: '0.01',
    });
  };
}

function seedToken(a: TestApp): number {
  const now = a.ctx.clock.now().toISOString();
  return Number(
    a.ctx.db.prepare("INSERT INTO pulse_tokens (mint, symbol, stage, first_seen_at, updated_at, score, mcap_usd) VALUES (?, 'FOX', 'new', ?, ?, 72, 15000)").run(MINT, now, now).lastInsertRowid,
  );
}

describe('paper quotes and stats', () => {
  it('reads a Jupiter quote; no route is null', () => {
    expect(parseQuote({ outAmount: '462044067828', priceImpactPct: '0.0154' })).toEqual({ outRaw: 462044067828n, impactPct: 1.54 });
    expect(parseQuote({ error: 'Could not find any route' })).toBeNull();
    expect(parseQuote({ outAmount: 'x' })).toBeNull();
  });

  it('win rate, profit factor and drawdown come from the journal only', () => {
    const s = statsOf(
      [
        {
          pnlSol: 1,
          pnlPct: 100,
          exitReason: 'тейк-профит +100%',
          closedAt: 'a',
        },
        { pnlSol: -0.5, pnlPct: -50, exitReason: 'стоп −50%', closedAt: 'b' },
        {
          pnlSol: -1,
          pnlPct: -100,
          exitReason: 'не продаётся: нет маршрута',
          closedAt: 'c',
        },
      ],
      10,
    );
    expect(s).toMatchObject({
      closed: 3,
      wins: 1,
      winRate: 33.3,
      pnlSol: -0.5,
      profitFactor: 0.67,
      deadCoins: 1,
    });
    expect(s.maxDrawdownPct).toBeCloseTo((1.5 / 11) * 100, 0);
  });
});

describe('paper account', () => {
  it('buys at the quote with fees, marks, takes profit, and pays the cash back', async () => {
    app = createTestApp({ now: '2026-11-28T13:00:00', modules: ['pulse'] });
    const pulse = app.client(pulseContract);
    const id = seedToken(app);
    const state = { solPerToken: 0.000001, dead: false };
    app.http.handler = market(state);

    await expect(
      pulse.paperBuy({
        tokenId: id,
        sizeSol: 1,
        reason: '  ',
        takeProfitPct: 100,
        stopLossPct: 40,
      }),
    ).rejects.toThrow();
    const t = await pulse.paperBuy({
      tokenId: id,
      sizeSol: 1,
      reason: 'чек-лист чистый, объём растёт',
      takeProfitPct: 100,
      stopLossPct: 40,
    });
    expect(t.status).toBe('open');
    expect(t.costSol).toBeCloseTo(1.0005, 6);
    // fees and the haircut: right after the buy the position is worth less than it cost
    expect(t.valueSol!).toBeLessThan(t.costSol);
    expect(t.impactPct).toBe(1.5);
    let b = await pulse.paper();
    expect(b.account.cashSol).toBeCloseTo(10 - 1.0005, 6);

    state.solPerToken *= 2.3;
    const after = await pulse.paperMark({ id: t.id });
    expect(after.status).toBe('closed');
    expect(after.exitReason).toContain('тейк-профит');
    expect(after.pnlSol!).toBeGreaterThan(1);
    b = await pulse.paper();
    expect(b.open).toHaveLength(0);
    expect(b.stats).toMatchObject({ closed: 1, wins: 1 });
    expect(b.account.cashSol).toBeCloseTo(10 - 1.0005 + after.exitSol!, 6);
    // the coin is followed from the buy on
    expect((app.ctx.db.prepare('SELECT tracked FROM pulse_tokens WHERE id = ?').get(id) as { tracked: number }).tracked).toBe(1);
    // only quotes were asked: nothing was sent anywhere
    expect(app.http.calls.every((c) => c.url.startsWith('https://lite-api.jup.ag/swap/v1/quote?') && (!c.init?.method || c.init.method === 'GET'))).toBe(true);
  });

  it('a coin with no route to sell is written off after a few marks; cannot buy beyond the cash', async () => {
    app = createTestApp({ now: '2026-11-28T13:00:00', modules: ['pulse'] });
    const pulse = app.client(pulseContract);
    const id = seedToken(app);
    const state = { solPerToken: 0.000001, dead: false };
    app.http.handler = market(state);
    await expect(
      pulse.paperBuy({
        tokenId: id,
        sizeSol: 50,
        reason: 'слишком много',
        takeProfitPct: null,
        stopLossPct: null,
      }),
    ).rejects.toThrow(/демо-счёте/);
    const t = await pulse.paperBuy({
      tokenId: id,
      sizeSol: 2,
      reason: 'проверка рага',
      takeProfitPct: null,
      stopLossPct: null,
    });
    state.dead = true;
    await pulse.paperMark({ id: t.id });
    await pulse.paperMark({ id: t.id });
    const dead = await pulse.paperMark({ id: t.id });
    expect(dead.status).toBe('closed');
    expect(dead.exitSol).toBe(0);
    expect(dead.pnlPct).toBe(-100);
    const b = await pulse.paper();
    expect(b.stats.deadCoins).toBe(1);
    await expect(pulse.paperReset({ startSol: 5 })).resolves.toMatchObject({
      startSol: 5,
      cashSol: 5,
      resets: 1,
    });
  });
});
