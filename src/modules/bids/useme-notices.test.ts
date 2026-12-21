import { afterEach, describe, expect, it } from 'vitest';
import { walled } from '@main/core/site-pause';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { bidsContract } from './contract';
import { readClosedNotices, titleKey } from './useme-notices';

const TODAY = '2026-12-21';

// one entry of the notifications page, as the browser copies it (the shape of 21.12.2026; made-up orders)
const notice = (title: string, at: string, ago: string, what = 'zostało zamknięte.') => `<div class="notifys__item ">
  <div class="notifys__notify-img"><img src="https://cdn.example/jobs-offers.svg" alt=""></div>
  <div class="notifys__notify-content">
    <div class="notifys__notify-text  notifys__notify-text--unread pb-0">
      Zlecenie <a href="/pl/jobs/my-offer/1234567/">${title}</a> ${what}
    </div>
    <span class="notifys__notify-date px-0" title="${at}">
      ${ago}
    </span>
  </div>
</div>`;

describe("Useme's notices of closed orders", () => {
  it('reads the title and the exact day from the copied page, and passes over other notices', () => {
    const page = [
      notice('Strona www dla pracowni ceramiki &amp; galerii &#8211; etap 1', '2026-12-20 10:01', 'wczoraj'),
      notice('Logo dla piekarni', '2026-12-17 15:40', '4 dni temu', 'zostało zmodyfikowane przez Ktoś.'),
      notice('Specyfikacja zlecenia: panel klienta', '2026-12-17 11:00', '4 dni temu'),
    ].join('\n');
    expect(readClosedNotices(page, TODAY)).toEqual([
      { title: 'Strona www dla pracowni ceramiki & galerii – etap 1', on: '2026-12-20' },
      { title: 'Specyfikacja zlecenia: panel klienta', on: '2026-12-17' },
    ]);
  });

  it('reads plain text too, taking the latest day its words can mean', () => {
    const said = (ago: string) => readClosedNotices(`Zlecenie Sklep z herbatą zostało zamknięte.\n${ago}\n`, TODAY)[0];
    expect(said('52 minuty temu')?.on).toBe('2026-12-21');
    expect(said('godzinę temu')?.on).toBe('2026-12-21');
    expect(said('wczoraj')?.on).toBe('2026-12-20');
    expect(said('5 dni temu')?.on).toBe('2026-12-17');
    expect(said('2 tygodnie temu')?.on).toBe('2026-12-08');
    expect(said('2026-12-19 16:30')?.on).toBe('2026-12-19');
    expect(said('kiedyś')?.on).toBeNull();
    expect(readClosedNotices('Znajdź zlecenie. Zlecenia i oferty. Nic nowego.', TODAY)).toEqual([]);
  });

  it('reads the list of closed offers too, and never the list of open ones, which looks the same', () => {
    const list = (current: 'open' | 'closed') => {
      const item = (which: string, name: string) => `<li class="dashboard-navigation__sub-element ${which === current ? 'dashboard-navigation__sub-element--active' : ''}"><a href="https://useme.com/pl/dashboard/offers/${which}/"> ${name} </a></li>`;
      return `${item('open', 'Wysłane oferty')}${item('closed', 'Zamknięte oferty')}<a href="https://useme.com/pl/jobs/my-offer/1234567/" class="my-offer__name mb-4 stretched-link">
        Logo dla piekarni &amp; cukierni </a><a href="https://example.com/portfolio">https://example.com/portfolio</a>`;
    };
    expect(readClosedNotices(list('closed'), TODAY)).toEqual([{ title: 'Logo dla piekarni & cukierni', on: null }]);
    expect(readClosedNotices(list('open'), TODAY)).toEqual([]);
    // no mark of the current page left in the copy: it could be either
    expect(readClosedNotices(list('closed').replaceAll('--active', ''), TODAY)).toEqual([]);
  });

  it('knows a title by its letters and digits', () => {
    expect(titleKey('Sklep  „Herbata” – B2B (etap 1)')).toBe(titleKey('sklep "Herbata" - B2B, etap 1'));
    expect(titleKey('Żółta łódź')).not.toBe(titleKey('Zolta lodz'));
  });
});

let app: TestApp;
afterEach(() => app?.close());
const boot = () => {
  app = createTestApp({ now: '2026-12-21T12:00:00', modules: ['bids', 'gigs'] });
  return app.client(bidsContract);
};

describe('closing offers by those notices', () => {
  it('marks the waiting offer of each closed order, leaves the rest, and can put them back', async () => {
    const bids = boot();
    const shop = await bids.create({ title: 'Sklep z herbatą', sentOn: '2026-12-15', notes: 'wariant A' });
    const open = await bids.create({ title: 'Strona pracowni', sentOn: '2026-12-15' });
    const chosen = await bids.create({ title: 'Panel klienta', sentOn: '2026-12-10', status: 'chosen' });
    const page = notice('Sklep z herbatą', '2026-12-19 16:30', '2 dni temu') + notice('Panel klienta', '2026-12-18 11:00', '3 dni temu') + notice('Tego nie znamy', '2026-12-18 11:00', '3 dni temu');
    const r = await bids.closeByNotices({ pasted: page });
    expect(r).toMatchObject({ notices: 3, closed: [{ id: shop.id, title: 'Sklep z herbatą' }], known: 1, unknown: ['Tego nie znamy'] });
    const by = async (id: number) => (await bids.list({})).find((b) => b.id === id)!;
    expect(await by(shop.id)).toMatchObject({ status: 'lost', followUpOn: null, notes: 'wariant A | 2026-12-21: заказ на Useme закрыт 2026-12-19 (уведомление Useme)' });
    expect([(await by(open.id)).status, (await by(chosen.id)).status]).toEqual(['sent', 'chosen']);

    // the same page again changes nothing
    expect(await bids.closeByNotices({ pasted: page })).toMatchObject({ closed: [], known: 2, undo: [] });

    expect(await bids.reopen({ undo: r.undo })).toBe(1);
    expect(await by(shop.id)).toMatchObject({ status: 'sent', notes: 'wariant A', followUpOn: shop.followUpOn });
  });

  it('knows an offer saved under a short title by the title of its order', async () => {
    const bids = boot();
    const gig = app.ctx.db
      .prepare("INSERT INTO gigs (source, ext_id, title, url, fetched_at) VALUES ('useme', '900001', 'Aplikacja webowa z gotowego prototypu – logowanie i płatności', 'https://useme.com/pl/jobs/x,900001/', '2026-12-10T10:00:00Z')")
      .run().lastInsertRowid;
    const bid = await bids.create({ title: 'Aplikacja z prototypu', sentOn: '2026-12-10', gigId: Number(gig) });
    const r = await bids.closeByNotices({ pasted: notice('Aplikacja webowa z gotowego prototypu – logowanie i płatności', '2026-12-18 16:00', '3 dni temu') });
    expect(r.closed.map((c) => c.id)).toEqual([bid.id]);
  });

  it('never guesses between offers with one title: an older closing is not the new order, two waiting ones go to the owner', async () => {
    const bids = boot();
    await bids.create({ title: 'Landing Page', sentOn: '2026-11-10', status: 'lost' });
    const fresh = await bids.create({ title: 'Landing Page', sentOn: '2026-12-18' });
    expect(await bids.closeByNotices({ pasted: notice('Landing Page', '2026-12-16 09:30', '5 dni temu') })).toMatchObject({ closed: [], known: 1, unknown: [] });
    // no day in the text: it may be either of them
    expect(await bids.closeByNotices({ pasted: 'Zlecenie Landing Page zostało zamknięte.' })).toMatchObject({ closed: [], unknown: ['Landing Page'] });
    const second = await bids.create({ title: 'Landing page', sentOn: '2026-12-19' });
    expect(await bids.closeByNotices({ pasted: notice('Landing Page', '2026-12-20 09:30', 'wczoraj') })).toMatchObject({ closed: [], unknown: ['Landing Page'] });
    expect((await bids.list({ statuses: ['sent'] })).map((b) => b.id).sort()).toEqual([fresh.id, second.id].sort());
  });

  it('behind the browser check the button asks Useme nothing and says so: the screen offers the paste', async () => {
    const bids = boot();
    await bids.create({ title: 'Sklep', url: 'https://useme.com/pl/jobs/sklep,900002/' });
    walled(app.ctx, 'useme');
    expect(await bids.checkClosed()).toMatchObject({ walled: true, checked: 0 });
    expect(app.http.calls).toHaveLength(0);
  });

  it('as an action of the Eye: closes by notices and by number, opens what Useme still has open, and one undo puts everything back', async () => {
    const bids = boot();
    const a = await bids.create({ title: 'Sklep z herbatą', sentOn: '2026-12-15' });
    const renamed = await bids.create({ title: 'Integracja magazynu', sentOn: '2026-12-15' });
    const wrong = await bids.create({ title: 'Platforma rezerwacji', sentOn: '2026-12-02', status: 'lost', notes: 'opieka' });
    app.ctx.actions.propose({ kind: 'bids.closed', source: 'assistant', payload: { notices: 'Zlecenie Sklep z herbatą zostało zamknięte. 2026-12-19', ids: [renamed.id], open: [wrong.id] } });
    const lost = async () => (await bids.list({ statuses: ['lost'] })).map((b) => b.id).sort();
    expect(await lost()).toEqual([a.id, renamed.id].sort());
    expect((await bids.list({})).find((b) => b.id === wrong.id)).toMatchObject({ status: 'sent', notes: 'opieka | 2026-12-21: на Useme заказ открыт, снова ждём' });
    const [entry] = app.ctx.actions.journal(1);
    expect(entry).toMatchObject({ kind: 'bids.closed', status: 'done' });
    app.ctx.actions.undo(entry!.id);
    expect(await lost()).toEqual([wrong.id]);
    expect((await bids.list({})).find((b) => b.id === wrong.id)!.notes).toBe('opieka');
  });
});
