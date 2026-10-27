import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { bidsContract } from './contract';

let app: TestApp;
afterEach(() => app?.close());

const boot = () => {
  app = createTestApp({ now: '2026-10-20T10:00:00', modules: ['bids'] });
  return app.client(bidsContract);
};

describe('bids module', () => {
  it('estimates what is left after Useme and schedules a nudge two days out', async () => {
    const bids = boot();
    const bid = await bids.create({ title: 'PDF generator', platform: 'useme', price: 1100, currency: 'PLN', days: 7 });
    expect(bid).toMatchObject({ status: 'sent', netEstimate: 932.2, waitingDays: 0, followUpOn: '2026-10-22', sentOn: '2026-10-20' });
    const fiverr = await bids.create({ title: 'Logo', platform: 'fiverr', price: 50, currency: 'USD' });
    expect(fiverr.netEstimate).toBeNull();
  });

  it('calls an offer silent after two days and counts the money that is still ahead', async () => {
    const bids = boot();
    await bids.create({ title: 'Fresh', price: 500 });
    const old = await bids.create({ title: 'Old', price: 1000, sentOn: '2026-10-17' });
    expect(old.waitingDays).toBe(3);
    const summary = await bids.summary();
    expect(summary).toMatchObject({ waiting: 2, silent: 1 });
    expect(summary.waitingNet).toBeGreaterThan(1200);
  });

  it('moves through the statuses and stops nudging once answered', async () => {
    const bids = boot();
    const bid = await bids.create({ title: 'Landing', price: 900 });
    const chosen = await bids.update({ id: bid.id, patch: { status: 'chosen' } });
    expect(chosen).toMatchObject({ status: 'chosen', followUpOn: null, waitingDays: null });
    await bids.update({ id: bid.id, patch: { status: 'won' } });
    const summary = await bids.summary();
    expect(summary.waiting).toBe(0);
    expect(summary.wonNet).toBeGreaterThan(700);
    expect(await bids.list({ statuses: ['sent'] })).toHaveLength(0);
    await bids.remove({ id: bid.id });
    await expect(bids.update({ id: bid.id, patch: { notes: 'x' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rejects an offer without a title or with a nonsense price', async () => {
    const bids = boot();
    await expect(bids.create({ title: '' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(bids.create({ title: 'x', price: -5 })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('counts what the offers produced, by kind of work, price and platform; withdrawn ones do not count', async () => {
    const bids = boot();
    const a = await bids.create({ title: 'Strona internetowa dla fotografa', price: 2000 });
    const b = await bids.create({ title: 'Strona internetowa restauracji', price: 3200 });
    const c = await bids.create({ title: 'Wektoryzacja logo', price: 100 });
    const d = await bids.create({ title: 'Sklep internetowy', price: 4000 });
    await bids.update({ id: a.id, patch: { status: 'chosen' } });
    await bids.update({ id: b.id, patch: { status: 'lost' } });
    await bids.update({ id: d.id, patch: { status: 'withdrawn' } });
    void c;
    const o = await bids.outcomes();
    expect(o.totals).toEqual({ sent: 3, chosen: 1, lost: 1, waiting: 1 });
    expect(o.byKind).toEqual([
      { key: 'site', sent: 2, chosen: 1, lost: 1 },
      { key: 'logo', sent: 1, chosen: 0, lost: 0 },
    ]);
    expect(o.byPrice.map((r) => r.key)).toEqual(['до 500', '1500–3000', 'от 3000']);
    expect(o.byPlatform).toEqual([{ key: 'useme', sent: 3, chosen: 1, lost: 1 }]);
  });
});
