import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { marketContract } from './contract';
import { EtsyApi, parseListings, parseShop } from './etsy';
import { MarketService } from './service';
import { isYoungWinner, salesPerYear, scoreOf, verdictOf } from './score';

let app: TestApp;
afterEach(() => app?.close());

const NOW = '2026-11-11T10:00:00';

describe('market score', () => {
  it('rewards young winners, punishes giants, crowds and cheap prices', () => {
    const base = { results: null, youngWinners: 3, youngSalesYr: 8000, giants: 0, medianUsd: 19 };
    expect(scoreOf(base)).toBeGreaterThan(scoreOf({ ...base, giants: 3 }));
    expect(scoreOf(base)).toBeGreaterThan(scoreOf({ ...base, youngWinners: 1 }));
    expect(scoreOf(base)).toBeGreaterThan(scoreOf({ ...base, medianUsd: 3 }));
    expect(scoreOf(base)).toBeGreaterThan(scoreOf({ ...base, results: 500_000 }));
    expect(verdictOf(base)).toBe('go');
    // broad phrase held by giants: a newcomer cannot move them, however big the demand
    expect(verdictOf({ results: null, youngWinners: 1, youngSalesYr: 2000, giants: 4, medianUsd: 10 })).toBe('skip');
    expect(verdictOf({ results: null, youngWinners: 1, youngSalesYr: 2200, giants: 0, medianUsd: 16 })).toBe('watch');
  });

  it('a shop counts from the middle of its opening year, at least half a year; young winners need 100+ sales', () => {
    const now = new Date('2026-11-11T00:00:00Z');
    expect(salesPerYear(1100, 2026, now)).toBe(2200);
    expect(Math.round(salesPerYear(1000, 2021, now))).toBe(188);
    expect(isYoungWinner(1100, 2026, now)).toBe(true);
    expect(isYoungWinner(1100, 2024, now)).toBe(false);
    expect(isYoungWinner(40, 2026, now)).toBe(false);
  });
});

describe('etsy parsing', () => {
  it('reads listings and shops defensively', () => {
    const l = parseListings({ count: 1234, results: [{ listing_id: 1, shop_id: 9, title: 'Sheet', price: { amount: 1299, divisor: 100, currency_code: 'USD' }, num_favorers: 40, views: 900, type: 'download' }, { title: 'broken' }] });
    expect(l.count).toBe(1234);
    expect(l.listings).toHaveLength(1);
    expect(l.listings[0]).toMatchObject({ price: 12.99, currency: 'USD', favorites: 40, digital: true });
    expect(parseShop({ shop_id: 9, shop_name: 'SheetCo', transaction_sold_count: 1100, create_date: Date.UTC(2026, 0, 5) / 1000, listing_active_count: 300 })).toEqual({ shopId: 9, name: 'SheetCo', sales: 1100, sinceYear: 2026, listings: 300 });
    expect(parseShop({})).toBeNull();
  });
});

describe('market watch', () => {
  it('imports the first research, measures through the API, and walks the oldest phrase first', async () => {
    app = createTestApp({ now: NOW, modules: ['market'] });
    const market = app.client(marketContract);
    const calls: string[] = [];
    const fake = new EtsyApi('k:s', async (url) => {
      calls.push(url);
      const body = url.includes('/listings/active')
        ? { count: 900, results: [1, 2, 3].map((i) => ({ listing_id: i, shop_id: i < 3 ? 70 : 71, title: 't', price: { amount: 1500, divisor: 100, currency_code: 'USD' }, num_favorers: 10, views: 100 })) }
        : url.endsWith('/70')
          ? { shop_id: 70, shop_name: 'NewHit', transaction_sold_count: 1100, create_date: Date.UTC(2026, 1, 1) / 1000 }
          : { shop_id: 71, shop_name: 'OldSlow', transaction_sold_count: 500, create_date: Date.UTC(2016, 1, 1) / 1000 };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    let keyed = false;
    const svc = new MarketService(app.ctx, { api: () => (keyed ? fake : null) });

    const imp = await market.importBrowser({
      items: [{ keyword: 'Barber Client Tracker Spreadsheet', niche: 'barbers', product: 'spreadsheet', at: '2026-11-11T05:00:00.000Z', pages: 6, sampled: 11, medianPrice: 64, currency: 'PLN', shops: [{ name: 'ProsperaLab', sales: 1100, since: 2026 }], note: '' }],
    });
    expect(imp).toEqual({ keywords: 1, measurements: 1 });
    // the same research again adds nothing
    expect((await market.importBrowser({ items: [{ keyword: 'barber client tracker spreadsheet', niche: 'barbers', product: 'spreadsheet', at: '2026-11-11T05:00:00.000Z', pages: 6, sampled: 11, medianPrice: 64, currency: 'PLN', shops: [], note: '' }] })).measurements).toBe(0);
    await market.add({ items: [{ keyword: 'wedding budget spreadsheet', niche: 'weddings', product: 'spreadsheet' }] });

    let board = await market.board();
    const seeded = board.rows.find((r) => r.keyword === 'barber client tracker spreadsheet')!;
    expect(seeded).toMatchObject({ via: 'browser', results: 288, youngWinners: 1, youngSalesYr: 2200, giants: 0, medianUsd: 16, verdict: 'watch' });
    expect(board.status.hasKey).toBe(false);

    // without the key the watch does nothing
    expect(await svc.scanNext()).toBeNull();
    keyed = true;
    // never measured first: the wedding phrase, not the seeded one
    const measured = await svc.scanNext();
    expect(measured?.keyword).toBe('wedding budget spreadsheet');
    expect(measured).toMatchObject({ via: 'etsy-api', results: 900, medianUsd: 15, youngWinners: 1, giants: 0 });
    expect(measured!.topShops.map((s) => s.name)).toEqual(['NewHit', 'OldSlow']);
    expect(calls.filter((c) => c.includes('/shops/'))).toHaveLength(2);
    // both measured within a day: nothing is due
    expect(await svc.scanNext()).toBeNull();

    // a day later the seeded phrase is measured again; shop counters come from the weekly cache
    app.clock.set('2026-11-12T10:00:00');
    const again = await svc.scanNext();
    expect(again?.keyword).toBe('barber client tracker spreadsheet');
    expect(again?.measurements).toBe(2);
    expect(again?.trend).not.toBeNull();
    expect(calls.filter((c) => c.includes('/shops/'))).toHaveLength(2);

    board = await market.board();
    expect(board.counts.go + board.counts.watch + board.counts.skip).toBe(2);
  });
});
