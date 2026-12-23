import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { marketContract } from './contract';
import { bidIn, budgetOf, inFamily, judgeExperiment, roomOf, statsOf, upperBound, type BidRow, type GigRow } from './ventures';

let app: TestApp;
afterEach(() => app?.close());

const NOW = new Date('2026-12-23T12:00:00Z');
const gig = (id: number, title: string, category: string, extra: Partial<GigRow> = {}): GigRow => ({ id, title, summary: '', category, budget: '', offers: 10, fetched_at: '2026-12-10T10:00:00Z', ...extra });

describe('opportunities from the market’s own requests (23.12)', () => {
  it('a request falls into a family by its words, and «for a person» only in the categories of human work', () => {
    expect(inFamily('marketplace', gig(1, 'Integracja Allegro z hurtownią XML', 'Sklepy internetowe'))).toBe(true);
    expect(inFamily('human-to-auto', gig(2, 'Asystentka do obsługi maili', 'Wirtualna asystentura'))).toBe(true);
    expect(inFamily('human-to-auto', gig(3, 'Asystentka do obsługi maili', 'Strony internetowe'))).toBe(false);
    expect(inFamily('landing', gig(4, 'Landing page dla gabinetu', 'Grafika 2D'))).toBe(false);
    expect(inFamily('landing', gig(5, 'Landing page dla gabinetu', 'Strony internetowe'))).toBe(true);
  });

  it('budgets are read from the zloty only', () => {
    expect(budgetOf('3000,00 PLN')).toBe(3000);
    expect(budgetOf('1 500,00 zł')).toBe(1500);
    expect(budgetOf('500 EUR')).toBeNull();
    expect(budgetOf('')).toBeNull();
  });

  it('a family’s numbers: demand a month, the middle budget and competition, and what our offers got', () => {
    const gigs = [
      gig(1, 'Allegro XML', 'Sklepy internetowe', { budget: '2000,00 PLN', offers: 40 }),
      gig(2, 'BaseLinker integracja', 'Oprogramowanie', { budget: '1000,00 PLN', offers: 20 }),
      gig(3, 'Allegro opisy', 'Copywriting', { offers: 30, fetched_at: '2026-11-25T10:00:00Z' }),
      gig(4, 'Allegro stary', 'Copywriting', { fetched_at: '2026-08-01T10:00:00Z' }),
      gig(5, 'Logo', 'Grafika 2D'),
    ];
    const bids: BidRow[] = [
      { title: '', gig_id: 1, status: 'lost', price: 1900, sent_on: '2026-12-10', created_at: '2026-12-10', replied_on: null },
      { title: '', gig_id: 2, status: 'sent', price: 900, sent_on: '2026-12-11', created_at: '2026-12-11', replied_on: '2026-12-12' },
      { title: '', gig_id: 5, status: 'won', price: 300, sent_on: '2026-12-11', created_at: '2026-12-11', replied_on: null },
    ];
    const s = statsOf('marketplace', gigs, bids, NOW);
    // the August one is out of the 90 days; the feed began 28 days ago, so the month is counted from that
    expect(s).toMatchObject({ requests: 3, budget: 1500, budgets: 2, competitors: 30, bids: 2, answered: 1, won: 0, lost: 1 });
    expect(s.perMonth).toBeCloseTo(3.2, 1);
    // an offer sent from the browser while the feed stood behind the wall has no request row: its title tells the family
    const blind: BidRow = { title: 'Automatyzacja AI dla Allegro (szkice z pliku XML)', gig_id: null, status: 'sent', price: 1900, sent_on: '2026-12-23', created_at: '2026-12-23', replied_on: null };
    expect(statsOf('marketplace', gigs, [...bids, blind], NOW).bids).toBe(3);
    expect(bidIn('marketplace', blind, new Set())).toBe(true);
    expect(bidIn('landing', blind, new Set())).toBe(false);
    // a family told by its category alone cannot be told from a title
    expect(bidIn('human-to-auto', { title: 'Wirtualna asystentka', gig_id: null }, new Set())).toBe(false);
    // a bid with a request row is judged by the request, not by its title
    expect(bidIn('marketplace', { title: 'Allegro', gig_id: 5 }, new Set([1, 2]))).toBe(false);
    expect(roomOf(s, 1000)).toBe(Math.round((s.perMonth * 1500) / 31));
  });

  it('none out of n: the share is most likely below 3/n, and a single try says nothing', () => {
    expect(upperBound(0, 214)).toBeCloseTo(0.014, 3);
    expect(upperBound(0, 2)).toBe(1);
    expect(upperBound(1, 10)).toBeNull();
    expect(upperBound(0, 0)).toBeNull();
  });

  it('only a paid order confirms a test; silence on all its offers or the end of its term refutes it', () => {
    const e = { max_offers: 10, ends_on: '2026-12-30' };
    expect(judgeExperiment(e, 3, 1, 1, '2026-12-24').status).toBe('confirmed');
    expect(judgeExperiment(e, 10, 0, 0, '2026-12-24').status).toBe('refuted');
    expect(judgeExperiment(e, 10, 2, 0, '2026-12-24').status).toBeNull();
    expect(judgeExperiment(e, 4, 2, 0, '2026-12-31')).toMatchObject({ status: 'refuted', verdict: expect.stringContaining('срок вышел') });
  });
});

describe('the owner’s tests and lines of work', () => {
  function seed() {
    app = createTestApp({ now: '2026-12-23T12:00:00Z', modules: ['market', 'gigs', 'bids', 'leads'] });
    const db = app.ctx.db;
    const g = db.prepare("INSERT INTO gigs (source, ext_id, title, url, summary, fetched_at, budget, offers, category) VALUES ('useme', ?, ?, ?, '', ?, ?, ?, ?)");
    for (let i = 0; i < 12; i++) g.run(`a${i}`, `Integracja Allegro XML ${i}`, `https://useme.com/pl/jobs/a,${i}/`, '2026-12-10T10:00:00Z', '2000,00 PLN', 15, 'Sklepy internetowe');
    return { api: app.client(marketContract), db };
  }

  it('a test runs within its limits, a paid order confirms it, and it becomes a line of work with the price paid', async () => {
    const { api, db } = seed();
    let b = await api.ventures();
    const m = b.opportunities.find((o) => o.family === 'marketplace')!;
    expect(m).toMatchObject({ status: 'open', few: false });
    expect(m.stats.requests).toBe(12);

    b = await api.ventureStart({ family: 'marketplace', hypothesis: 'Sklepy na Allegro zapłacą za import XML', maxOffers: 5, maxHours: 6, days: 14 });
    expect(b.opportunities.find((o) => o.family === 'marketplace')!.status).toBe('testing');
    await expect(api.ventureStart({ family: 'marketplace', hypothesis: 'drugi raz to samo zadanie', maxOffers: 5, maxHours: 6, days: 14 })).rejects.toThrow(/уже идёт/);

    const gid = (db.prepare("SELECT id FROM gigs WHERE ext_id = 'a1'").get() as { id: number }).id;
    b = await api.ventures();
    // the first offer went from the browser: no request row, the title says Allegro and XML
    db.prepare("INSERT INTO bids (title, url, price, sent_on, status, gig_id, created_at, updated_at) VALUES ('Automatyzacja AI dla Allegro (szkice z pliku XML)', 'u0', 1900, '2026-12-23', 'sent', NULL, ?, ?)").run('2026-12-23', '2026-12-23');
    b = await api.ventures();
    expect(b.experiments[0]).toMatchObject({ status: 'running', offers: 1, won: 0 });
    db.prepare("INSERT INTO bids (title, url, price, sent_on, status, gig_id, created_at, updated_at) VALUES ('x', 'u1', 1800, '2026-12-23', 'won', ?, ?, ?)").run(gid, '2026-12-23', '2026-12-23');
    b = await api.ventures();
    expect(b.experiments[0]).toMatchObject({ status: 'running', offers: 2, won: 1 });

    const { venturesService } = await import('./main');
    expect(venturesService(app.ctx).settle()).toBe(1);
    b = await api.ventures();
    expect(b.experiments[0]).toMatchObject({ status: 'confirmed', verdict: expect.stringContaining('платный заказ') });

    b = await api.ventureCell({ experimentId: b.experiments[0]!.id, offer: 'Import XML → Allegro, 1800 zł' });
    expect(b.cells[0]).toMatchObject({ offer: 'Import XML → Allegro, 1800 zł', price: 1800, status: 'active', won: 1, revenue: 1800 });
    expect(b.opportunities.find((o) => o.family === 'marketplace')!.status).toBe('cell');
    b = await api.ventureCellClose({ id: b.cells[0]!.id });
    expect(b.cells[0]!.status).toBe('closed');
  });

  it('a refuted test says so, and only a test with a paid order becomes a line of work', async () => {
    const { api } = seed();
    let b = await api.ventureStart({ family: 'marketplace', hypothesis: 'Sklepy na Allegro zapłacą za import XML', maxOffers: 5, maxHours: 6, days: 3 });
    app.clock.set('2026-12-28T12:00:00Z');
    const { venturesService } = await import('./main');
    venturesService(app.ctx).settle();
    b = await api.ventures();
    expect(b.experiments[0]).toMatchObject({ status: 'refuted', verdict: expect.stringContaining('заказов 0') });
    expect(b.opportunities.find((o) => o.family === 'marketplace')!.status).toBe('closed');
    await expect(api.ventureCell({ experimentId: b.experiments[0]!.id, offer: '' })).rejects.toThrow(/оплаченным заказом/);
  });

  it('«not ours» moves a family to the end; the channels tell the truth even when it is zero', async () => {
    const { api } = seed();
    const b = await api.ventureDecide({ family: 'marketplace', status: 'dismissed' });
    expect(b.opportunities.at(-1)!.family).toBe('marketplace');
    expect(b.truth.map((t) => t.channel)).toEqual(['useme', 'letters']);
  });
});
