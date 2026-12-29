import { afterEach, describe, expect, it } from 'vitest';
import { isPaused, refused, walled } from '@main/core/site-pause';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { bidsContract } from './contract';
import { lookAtClosedOrders } from './main';

let app: TestApp;
afterEach(() => app?.close());

const boot = () => {
  app = createTestApp({ now: '2026-10-20T10:00:00', modules: ['bids'] });
  return app.client(bidsContract);
};

// a Useme order page as a visitor sees it (see useme-page.test.ts for the real shapes)
const orderPage = (until: string, offerLinkOf: string | null) =>
  `<script type="application/ld+json">{"@type": "JobPosting", "validThrough": "${until}"}</script><dt>Budżet</dt><dd>1000,00 PLN</dd><dt>Ważne przez</dt><dd>30 dni</dd>` +
  (offerLinkOf ? `<a href="/pl/jobs/${offerLinkOf}/offer/start/">Dodaj ofertę</a><a href="/pl/mesg/compose/${offerLinkOf}/1/">Zapytaj o szczegóły</a>` : '');
const openPage = (id: string) => orderPage('2026-11-29', id);
const closedPage = () => orderPage('2026-11-29', null);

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
    const o = await bids.outcomes();
    expect(o.totals).toEqual({ sent: 3, replied: 1, chosen: 1, lost: 1, waiting: 1 });
    expect(o.byKind).toEqual([
      { key: 'site', sent: 2, replied: 1, chosen: 1, lost: 1 },
      { key: 'logo', sent: 1, replied: 0, chosen: 0, lost: 0 },
    ]);
    expect(o.byPrice.map((r) => r.key)).toEqual(['до 500', '1500–3000', 'от 3000']);
    expect(o.byPlatform).toEqual([{ key: 'useme', sent: 3, replied: 1, chosen: 1, lost: 1 }]);
    // a client who wrote back counts as the offer working, before anyone is chosen (22.12)
    await bids.update({ id: c.id, patch: { repliedOn: '2026-10-20' } });
    const after = await bids.outcomes();
    expect(after.totals.replied).toBe(2);
    expect(after.byKind.find((r) => r.key === 'logo')).toMatchObject({ replied: 1, chosen: 0 });
    await bids.update({ id: c.id, patch: { repliedOn: null } });
    expect((await bids.outcomes()).totals.replied).toBe(1);
  });

  it('marks a waiting Useme offer as lost when its deadline has passed or its order is still gone a day later, and leaves open ones alone', async () => {
    const bids = boot();
    app.http.handler = (url) => {
      if (url.includes('/gone,1')) return new Response('nope', { status: 404 });
      if (url.includes('/old,2')) return new Response('<script type="application/ld+json">{"validThrough": "2026-10-01"}</script>');
      return new Response(openPage('300003'));
    };
    const gone = await bids.create({ title: 'Gone', url: 'https://useme.com/pl/jobs/gone,100001/' });
    const old = await bids.create({ title: 'Old', url: 'https://useme.com/pl/jobs/old,200002/' });
    const open = await bids.create({ title: 'Open', url: 'https://useme.com/pl/jobs/open,300003/' });
    const hand = await bids.create({ title: 'By hand', platform: 'fiverr', url: 'https://fiverr.com/x' });
    const r = await bids.checkClosed();
    expect(r).toMatchObject({ checked: 3, failed: 0, pending: 1 });
    expect(r.closed.map((c) => [c.id, c.reason])).toEqual([[old.id, 'expired']]);
    // an edited order is hidden until Useme has looked at it again: hours are not enough, a day is
    app.clock.set('2026-10-20T19:00:00');
    expect(await bids.checkClosed()).toMatchObject({ closed: [], pending: 1 });
    app.clock.set('2026-10-21T11:00:00');
    expect((await bids.checkClosed()).closed.map((c) => [c.id, c.reason])).toEqual([[gone.id, 'removed']]);
    const list = await bids.list({});
    const status = (id: number) => list.find((b) => b.id === id)!.status;
    expect([status(gone.id), status(old.id), status(open.id), status(hand.id)]).toEqual(['lost', 'lost', 'sent', 'sent']);
    expect(list.find((b) => b.id === gone.id)!.notes).toContain('автопроверка');
  });

  it('turns an offer into «отказ» when its client closed the order early, but only on a second look hours later', async () => {
    const bids = boot();
    const closedIds = new Set(['400004']);
    app.http.handler = (url) => {
      const id = /,(\d+)\//.exec(url)![1]!;
      return new Response(closedIds.has(id) ? closedPage() : openPage(id));
    };
    const early = await bids.create({ title: 'Strona hydraulika', url: 'https://useme.com/pl/jobs/strona-internetowa,400004/' });
    const open = await bids.create({ title: 'Audyt', url: 'https://useme.com/pl/jobs/audyt,500005/' });
    const chosen = await bids.create({ title: 'Wybrali nas', url: 'https://useme.com/pl/jobs/wybrali,600006/' });
    await bids.update({ id: chosen.id, patch: { status: 'chosen' } });

    // first sight of the closed order: nothing changes yet
    const first = await bids.checkClosed();
    expect(first).toMatchObject({ checked: 2, failed: 0, closed: [], pending: 1, stopped: false, suspicious: false });
    expect(app.http.calls.some((c) => c.url.includes('600006'))).toBe(false);
    // an hour later it is still too early to be sure
    app.clock.set('2026-10-20T11:00:00');
    expect(await bids.checkClosed()).toMatchObject({ closed: [], pending: 1 });
    // past the confirmation gap the second look decides
    app.clock.set('2026-10-20T12:30:00');
    const third = await bids.checkClosed();
    expect(third.closed).toEqual([{ id: early.id, title: 'Strona hydraulika', reason: 'closed' }]);
    expect(third.pending).toBe(0);
    const list = await bids.list({});
    const byId = (id: number) => list.find((b) => b.id === id)!;
    expect([byId(early.id).status, byId(open.id).status, byId(chosen.id).status]).toEqual(['lost', 'sent', 'chosen']);
    expect(byId(early.id).notes).toContain('заказ на Useme закрыт');
  });

  it('forgets a closed look when the order is seen open again (a client editing it can send it to moderation for a while)', async () => {
    const bids = boot();
    let closed = true;
    app.http.handler = () => new Response(closed ? closedPage() : openPage('700007'));
    const bid = await bids.create({ title: 'Edytowane', url: 'https://useme.com/pl/jobs/edytowane,700007/' });
    expect((await bids.checkClosed()).pending).toBe(1);
    closed = false;
    app.clock.set('2026-10-20T13:00:00');
    expect(await bids.checkClosed()).toMatchObject({ closed: [], pending: 0 });
    // closed again later: the gap starts over, so the first look after that does not decide
    closed = true;
    app.clock.set('2026-10-20T17:00:00');
    expect(await bids.checkClosed()).toMatchObject({ closed: [], pending: 1 });
    expect((await bids.list({})).find((b) => b.id === bid.id)!.status).toBe('sent');
  });

  it("waits a day at Useme's browser check: nothing marked, nothing counted as refused", async () => {
    const bids = boot();
    app.http.handler = () => new Response('<html><head><title>Just a moment...</title></head></html>', { status: 403, headers: { 'cf-mitigated': 'challenge' } });
    for (let i = 1; i <= 2; i++) await bids.create({ title: `Zlecenie ${i}`, url: `https://useme.com/pl/jobs/zlecenie,90000${i}/` });
    expect(await bids.checkClosed()).toMatchObject({ checked: 0, walled: true, stopped: false, closed: [], pending: 0 });
    expect(app.http.calls).toHaveLength(1);
    app.clock.advanceMinutes(20 * 60);
    expect(isPaused(app.ctx, 'useme')).toBe(true);
    app.clock.advanceMinutes(5 * 60);
    expect(isPaused(app.ctx, 'useme')).toBe(false);
  });

  it('takes its old alarm off the board when the orders feed was the one that met the wall; an ordinary refusal keeps it', async () => {
    boot();
    const alarm = () => app.ctx.health.broken().some((b) => b.job === 'bids.closed');
    app.ctx.health.fail('bids.closed', 'проверка закрытых заказов по офертам', { error: 'Useme не пустил к страницам заказов', after: 1 });
    refused(app.ctx, 'useme');
    await lookAtClosedOrders(app.ctx);
    expect(alarm()).toBe(true);
    walled(app.ctx, 'useme');
    await lookAtClosedOrders(app.ctx);
    expect(alarm()).toBe(false);
    expect(app.http.calls).toHaveLength(0);
  });

  it('stops at once when Useme refuses the pages, and marks nothing when nearly every order looks closed at once', async () => {
    const bids = boot();
    app.http.handler = (url) => (url.includes(',800002/') ? new Response('<title>Access denied | useme.com used Cloudflare to restrict access</title>', { status: 403 }) : new Response(openPage(/,(\d+)\//.exec(url)![1]!)));
    for (let i = 1; i <= 3; i++) await bids.create({ title: `Zlecenie ${i}`, url: `https://useme.com/pl/jobs/zlecenie,80000${i}/` });
    const refused = await bids.checkClosed();
    expect(refused).toMatchObject({ checked: 1, failed: 1, stopped: true });
    expect(app.http.calls.some((c) => c.url.includes(',800003/'))).toBe(false);

    // a renamed link at Useme would make every order look closed: nothing is marked, not even as «looks closed»
    app.http.handler = () => new Response(closedPage());
    for (let i = 4; i <= 9; i++) await bids.create({ title: `Zlecenie ${i}`, url: `https://useme.com/pl/jobs/zlecenie,80000${i}/` });
    const odd = await bids.checkClosed();
    expect(odd).toMatchObject({ checked: 9, suspicious: true, pending: 0, closed: [] });
    app.clock.set('2026-10-20T18:00:00');
    expect(await bids.checkClosed()).toMatchObject({ suspicious: true, closed: [] });
    expect((await bids.list({ statuses: ['lost'] })).length).toBe(0);
  });

  it('says in words what the numbers show, and only when there are enough offers behind them', async () => {
    const bids = boot();
    expect((await bids.outcomes()).insights).toEqual([]);
    for (let i = 0; i < 6; i++) await bids.create({ title: `Strona internetowa ${i}`, price: 900, sentOn: '2026-10-01' });
    const o = await bids.outcomes();
    expect(o.insights.some((t) => t.includes('ни одну не выбрали'))).toBe(true);
    expect(o.insights.some((t) => t.includes('больше двух недель'))).toBe(true);
    expect(o.byCompetition.every((r) => r.key === 'неизвестно')).toBe(true);
  });
});

describe('what the client answered (29.12)', () => {
  it('a terminal writes the answer down, the outcomes count it, and the undo takes it back', async () => {
    const bids = boot();
    const bid = await bids.create({ title: 'Biurka', price: 1990 });
    const done = app.ctx.actions.propose({ kind: 'bids.answer', payload: { id: bid.id, answer: 'refused', why: 'интерьер неживой', on: '2026-10-19', closed: false }, source: 'assistant' });
    expect(done.status).toBe('done');
    expect((await bids.list({}))[0]).toMatchObject({ answer: 'refused', answerWhy: 'интерьер неживой', repliedOn: '2026-10-19', status: 'sent' });
    const seen = await bids.outcomes();
    expect(seen.totals.replied).toBe(1);
    expect(seen.insights.join(' ')).toContain('интерьер неживой');
    app.ctx.actions.undo(done.id);
    expect((await bids.list({}))[0]).toMatchObject({ answer: '', answerWhy: '', repliedOn: null });
  });

  it('an answer chosen by hand marks the offer as answered', async () => {
    const bids = boot();
    const bid = await bids.create({ title: 'X', price: 100 });
    expect(await bids.update({ id: bid.id, patch: { answer: 'sample' } })).toMatchObject({ answer: 'sample', repliedOn: '2026-10-20' });
  });
});
