import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { gigsContract } from './contract';
import { bidsContract } from '@modules/bids/contract';
import { gigsService } from './main';
import { offerKindOf } from '@shared/offer-kind';
import { draftOffer, priceFromBudget } from './offer';
import { parseBaza, parseJobicy, parseRedditListing, parseRemoteOk, parseRemotive, parseUseme, parseWorkingNomads, parseWwr, plain, scoreGig } from './sources';

const useme = (id: number, title: string, offers: number, budget = 'Do negocjacji') => `
<article class="job">
  <div class="job__headline"><strong aria-label="Acme Sp. z o.o.">Acme</strong>
    <div class="job__header-details--offers job__header-details"><span class="svg-icon"></span><span>${offers}</span></div></div>
  <div class="job__content"><a href="/pl/jobs/slug-${id},${id}/" class="pb-0 stretched-link job__title-link mb-0 job__title">
    ${title}
  </a><p class="mb-0 pb-0">${title} Szukamy osoby do wykonania &amp; wdrożenia.</p></div>
  <footer class="job__details"><div class="job__category"><a href="/pl/jobs/category/serwisy-internetowe,1/strony-internetowe,2/"><p>Strony internetowe</p></a></div>
  <div class="job__budget"><span class="job__budget-value">${budget}</span></div>
  <div class="job__skills"><a class="tag tag--jobs" href="/pl/tags/jobs/wordpress/">wordpress</a></div></footer>
</article>`;

let app: TestApp;
afterEach(() => app?.close());

const WWR = `<?xml version="1.0"?><rss><channel>
<item><title><![CDATA[Acme: Senior Next.js Developer]]></title><link>https://weworkremotely.com/remote-jobs/acme-nextjs</link><guid>https://weworkremotely.com/remote-jobs/acme-nextjs</guid><type>Contract</type><pubDate>Fri, 17 Oct 2026 10:00:00 +0000</pubDate><description><![CDATA[<p>Build a <b>landing page</b> &amp; dashboard</p>]]></description></item>
<item><title>no link here</title></item>
</channel></rss>`;

const FORHIRE = JSON.stringify({
  kind: 'Listing',
  data: {
    children: [
      { kind: 't3', data: { id: 'abc', title: '[Hiring] Logo designer for a coffee brand', permalink: '/r/forhire/comments/abc/x/', selftext: 'Budget $200', created_utc: 1792227600, link_flair_text: 'Hiring' } },
      { kind: 't3', data: { id: 'def', title: '[For Hire] Web developer, 5 years', permalink: '/r/forhire/comments/def/y/', selftext: '', created_utc: 1792227600, link_flair_text: 'For Hire' } },
    ],
  },
});

describe('feed parsers', () => {
  it('reads We Work Remotely items and unwraps the HTML', () => {
    const [gig, ...rest] = parseWwr(WWR);
    expect(rest).toEqual([]);
    expect(gig).toMatchObject({ company: 'Acme', title: 'Senior Next.js Developer', kind: 'contract', summary: 'Build a landing page & dashboard', postedAt: '2026-10-17T10:00:00.000Z' });
  });

  it('keeps only [Hiring] posts from a Reddit board, with the old id form so nothing read before doubles', () => {
    const gigs = parseRedditListing(FORHIRE, true);
    expect(gigs).toHaveLength(1);
    expect(gigs[0]).toMatchObject({ extId: 't3_abc', title: 'Logo designer for a coffee brand', kind: 'request', summary: 'Budget $200', url: 'https://www.reddit.com/r/forhire/comments/abc/x/', postedAt: '2026-10-17T09:00:00.000Z' });
    // owners asking for a site carry no tag: every post of a search counts
    expect(parseRedditListing(FORHIRE, false)).toHaveLength(2);
  });

  it('reads the JSON feeds and survives garbage', () => {
    expect(parseRemoteOk(JSON.stringify([{ legal: 'notice' }, { id: 1, position: 'Webflow designer', company: 'Foo', url: 'https://remoteok.com/1', salary_min: 40000, salary_max: 60000, tags: ['webflow'], date: '2026-10-17T00:00:00Z' }]))).toMatchObject([{ title: 'Webflow designer', budget: '$40000–60000/год' }]);
    expect(parseRemotive(JSON.stringify({ jobs: [{ id: 2, title: 'React dev', company_name: 'Bar', url: 'https://remotive.com/2', job_type: 'contract', publication_date: '2026-10-17T00:00:00' }] }))).toMatchObject([{ kind: 'contract' }]);
    expect(parseJobicy(JSON.stringify({ jobs: [{ id: 3, jobTitle: 'Logo designer', companyName: 'Baz', url: 'https://jobicy.com/3', jobType: ['Freelance'] }] }))).toMatchObject([{ kind: 'contract' }]);
    expect(parseWorkingNomads(JSON.stringify([{ url: 'https://workingnomads.com/4', title: 'Scraper dev', description: '<p>x</p>', tags: 'python' }]))).toHaveLength(1);
    for (const parse of [parseRemoteOk, parseRemotive, parseJobicy, parseWorkingNomads, parseWwr, (b: string) => parseRedditListing(b, true)]) expect(parse('not a feed at all')).toEqual([]);
  });

  it('reads the Useme list: id, title, offers, budget, category and skills', () => {
    const gigs = parseUseme(useme(146658, 'Strona internetowa dla fotografa – WordPress', 63, '2 000,00 PLN') + useme(146651, 'Wektoryzacja logo', 40) + '<article class="job">broken</article>');
    expect(gigs).toHaveLength(2);
    expect(gigs[0]).toMatchObject({
      extId: '146658',
      title: 'Strona internetowa dla fotografa – WordPress',
      company: 'Acme Sp. z o.o.',
      url: 'https://useme.com/pl/jobs/slug-146658,146658/',
      budget: '2 000,00 PLN',
      offers: 63,
      category: 'Strony internetowe',
      kind: 'request',
    });
    expect(gigs[0]!.summary).toContain('wordpress');
    expect(gigs[1]).toMatchObject({ budget: '', offers: 40 });
    expect(parseUseme('<html>nothing</html>')).toEqual([]);
  });

  it('scores Polish orders by our topics and never hides a Useme order', () => {
    expect(scoreGig('Strona internetowa dla fotografa', 'Strony internetowe · wordpress', 'request')).toBeGreaterThanOrEqual(5);
    expect(scoreGig('Wektoryzacja logo do druku', '', 'request')).toBeGreaterThanOrEqual(5);
    expect(scoreGig('UGC aktorka influencerka', 'Social media', 'request')).toBe(1);
  });

  it('keeps our kind of work above what only mentions a site in passing', () => {
    // work we sell: sites, shops, templates, logos
    for (const title of ['Przeniesienie sklepów DE, CZ na nowy szablon', 'Wykonanie logo', 'Zakład kamieniarski - Strona internetowa']) {
      expect(scoreGig(title, 'strony internetowe wordpress', 'request')).toBeGreaterThanOrEqual(4);
    }
    // calling, marketing, video and encyclopedia entries are not, even when the text says "strony internetowe"
    for (const title of ['Umawianie rozmów z lokalnymi firmami - strony internetowe, seo', 'Specjalista ds. marketingu i kampanii leadowych', 'Montażysta / Motion Designer - film produktowy']) {
      expect(scoreGig(title, 'strony internetowe wordpress landing', 'request')).toBeLessThanOrEqual(2);
    }
    // a site for a photo/video studio is a site; a booking system is software we build
    expect(scoreGig('Estetyczna strona wizytówkowa / portfolio dla studia fotografii i wideo', 'Strony internetowe', 'request')).toBeGreaterThanOrEqual(4);
    expect(scoreGig('Własny system rezerwacji wizyt', 'Oprogramowanie · system rezerwacji online', 'request')).toBeGreaterThanOrEqual(4);
    expect(scoreGig('Montaż wideo na stronę internetową', 'strony internetowe', 'request')).toBeLessThanOrEqual(2);
    // a title that names nothing we sell is capped even when the description is full of our words
    expect(scoreGig('Wikipedia', 'strony internetowe wordpress landing page elementor', 'request')).toBeLessThanOrEqual(2);
  });

  it('turns HTML and entities into one clean line', () => {
    expect(plain('&lt;p&gt;Hello&nbsp;&amp;   <b>world</b>&lt;/p&gt;')).toBe('Hello & world');
  });

  it('scores listings by our topics, title hits counting double', () => {
    expect(scoreGig('Landing page designer', '')).toBeGreaterThanOrEqual(2);
    expect(scoreGig('Office assistant', 'we use figma sometimes')).toBe(1);
    expect(scoreGig('Truck driver', 'must have a licence')).toBe(0);
    // a project beats a job, a senior title weighs less, a direct request always shows
    expect(scoreGig('Landing page designer', '', 'contract')).toBe(scoreGig('Landing page designer', '') + 2);
    expect(scoreGig('Senior frontend developer', '')).toBe(scoreGig('Frontend developer', '') - 1);
    expect(scoreGig('Looking for device owners', '', 'request')).toBe(1);
    expect(scoreGig('Office manager', '', 'contract')).toBe(0);
  });

  it('repairs text that was decoded as Latin-1 twice', () => {
    expect(plain('QuÃ© es Deazy')).toBe('Qué es Deazy');
    expect(plain('plain ascii stays')).toBe('plain ascii stays');
  });
});

describe('gigs service', () => {
  it('stores new listings once, hides off-topic ones, and keeps working when a feed fails', async () => {
    app = createTestApp({ modules: ['gigs'] });
    app.ctx.secrets.set('reddit.app', 'abcdefghij12:secretsecret123');
    app.http.handler = (url, init) => {
      if (url.includes('weworkremotely.com/categories/remote-programming')) return new Response(WWR);
      if (url === 'https://www.reddit.com/api/v1/access_token') return Response.json({ access_token: 'tok', expires_in: 3600 });
      if (url.startsWith('https://oauth.reddit.com/r/forhire/') && new Headers(init?.headers).get('authorization') === 'bearer tok') return new Response(FORHIRE);
      if (url.includes('remoteok')) return Response.json([{ id: 9, position: 'Truck dispatcher', company: 'X', url: 'https://remoteok.com/9' }]);
      return new Response('down', { status: 503 });
    };
    const client = app.client(gigsContract);

    const first = await client.refresh();
    expect(first.added).toBe(3);
    expect(first.errors.length).toBeGreaterThan(0);
    expect((await client.refresh()).added).toBe(0);

    const onTopic = await client.list({});
    expect(onTopic.map((g) => g.title).sort()).toEqual(['Logo designer for a coffee brand', 'Senior Next.js Developer']);
    expect((await client.list({ everything: true })).map((g) => g.title)).toContain('Truck dispatcher');

    const [gig] = onTopic;
    expect((await client.setStatus({ id: gig!.id, status: 'applied' })).status).toBe('applied');
    expect(await client.list({ status: 'applied' })).toHaveLength(1);
    expect(gigsService(app.ctx).freshCount()).toBe(1);

    const sources = await client.sources();
    expect(sources.find((s) => s.id === 'wwr-programming')).toMatchObject({ count: 1, lastError: null });
    expect(sources.find((s) => s.id === 'jobicy')?.lastError).toBe('HTTP 503');
  });
  // the Reddit boards used to wait for a key; the owner cannot get one (Reddit asks for an
  // application), so they are switched off and not listed at all
  it('reads no Reddit board and does not list them: they are off without an API key the owner can get', async () => {
    app = createTestApp({ modules: ['gigs'] });
    app.http.handler = () => new Response('down', { status: 503 });
    const client = app.client(gigsContract);
    await client.refresh();
    expect(app.http.calls.some((c) => c.url.includes('reddit.com'))).toBe(false);
    expect((await client.sources()).some((s) => s.id.startsWith('reddit-'))).toBe(false);
  });
  it('reads Useme (three pages) and only moves the offer count of an order it already has', async () => {
    app = createTestApp({ modules: ['gigs'] });
    let offers = 5;
    app.http.handler = (url) => {
      if (url.startsWith('https://useme.com/pl/jobs/')) return new Response(url.includes('page=') ? '' : useme(146658, 'Strona internetowa dla fotografa', offers));
      return new Response('down', { status: 503 });
    };
    const client = app.client(gigsContract);
    expect((await client.refresh()).added).toBe(1);
    offers = 12;
    expect((await client.refresh()).added).toBe(0); // within 15 minutes Useme is not read again: the old count stays
    expect((await client.list({ source: 'useme' }))[0]).toMatchObject({ offers: 5 });
    app.clock.advanceMinutes(16);
    expect((await client.refresh()).added).toBe(0);
    const [gig] = await client.list({ source: 'useme' });
    expect(gig).toMatchObject({ offers: 12, source: 'useme', status: 'new' });
    expect(gigsService(app.ctx).freshUseme()).toMatchObject({ count: 1, best: { title: 'Strona internetowa dla fotografa' } });
    await client.setStatus({ id: gig!.id, status: 'applied' });
    expect(gigsService(app.ctx).freshUseme()).toBeNull();
  });

  it('leaves Useme alone for three hours after it refused', async () => {
    app = createTestApp({ modules: ['gigs'] });
    app.http.handler = (url) => new Response('no', { status: url.startsWith('https://useme.com/') ? 403 : 503 });
    const asked = (): number => app.http.calls.filter((c) => c.url.startsWith('https://useme.com/')).length;
    const client = app.client(gigsContract);
    await client.refresh();
    expect(asked()).toBe(1);
    app.clock.advanceMinutes(60);
    await client.refresh();
    expect(asked()).toBe(1);
    app.clock.advanceMinutes(125);
    await client.refresh();
    expect(asked()).toBe(2);
  });

  it("meets Cloudflare's browser check as a wall: one quiet note, nothing broken, asked again a day later", async () => {
    app = createTestApp({ modules: ['gigs'] });
    const wall = (): Response => new Response('<html><head><title>Just a moment...</title></head></html>', { status: 403, headers: { 'cf-mitigated': 'challenge' } });
    app.http.handler = (url) => (url.startsWith('https://useme.com/') ? wall() : new Response('down', { status: 503 }));
    const asked = (): number => app.http.calls.filter((c) => c.url.startsWith('https://useme.com/')).length;
    const notes = () => app.notifier.shown.filter((n) => n.title.startsWith('Useme'));
    const client = app.client(gigsContract);

    await client.refresh();
    expect(asked()).toBe(1);
    expect(notes()).toHaveLength(1);
    expect(app.ctx.health.list().some((h) => h.job === 'gigs.useme')).toBe(false);
    expect((await client.sources()).find((s) => s.id === 'useme')!.lastError).toContain('только браузер');
    // not four hours later (an ordinary refusal would be asked again after three)
    app.clock.advanceMinutes(4 * 60);
    await client.refresh();
    expect(asked()).toBe(1);
    // a day later it asks once more; still a wall, so still no second note and nothing broken
    app.clock.advanceMinutes(21 * 60);
    await client.refresh();
    expect(asked()).toBe(2);
    expect(notes()).toHaveLength(1);
    expect(app.ctx.health.list().some((h) => h.job === 'gigs.useme')).toBe(false);

    // the wall is gone: the feed reads again and says so once
    app.clock.advanceMinutes(25 * 60);
    app.http.handler = (url) => (url.startsWith('https://useme.com/pl/jobs/') && !url.includes('page=') ? new Response(useme(146702, 'Strona dla piekarni', 3)) : new Response('down', { status: 503 }));
    await client.refresh();
    expect((await client.list({ source: 'useme' })).map((g) => g.title)).toContain('Strona dla piekarni');
    expect(notes()).toHaveLength(2);
    expect(notes()[1]!.title).toContain('снова открыто');
  });

  it('drafts an offer for an order and records the sent offer in Bids', async () => {
    app = createTestApp({ modules: ['gigs', 'bids'] });
    app.http.handler = (url) => (url.startsWith('https://useme.com/pl/jobs/') && !url.includes('page=') ? new Response(useme(146700, 'Sklep internetowy WooCommerce', 20, '3 000 - 5 000 PLN')) : new Response('down', { status: 503 }));
    const client = app.client(gigsContract);
    await client.refresh();
    const [gig] = await client.list({ source: 'useme' });
    const draft = await client.draft({ id: gig!.id });
    expect(draft).toMatchObject({ kind: 'shop', price: 4200, sentThisMonth: 0 });
    expect(draft.days).toBeGreaterThanOrEqual(7);
    expect(draft.text).toContain('4200 zł');
    expect(draft.text).toContain('Pozdrawiam');

    const { bidId } = await client.apply({ id: gig!.id, price: 4200, days: 14, notes: '' });
    const bid = (await app.client(bidsContract).list({})).find((b) => b.id === bidId);
    expect(bid).toMatchObject({ platform: 'useme', price: 4200, days: 14, status: 'sent', url: gig!.url });
    expect((await client.list({ status: 'applied' })).map((g) => g.id)).toEqual([gig!.id]);
    expect((await client.draft({ id: gig!.id })).sentThisMonth).toBe(1);
    // the offer knows its order, and the order shows the offer's state
    expect(bid?.gigId).toBe(gig!.id);
    expect((await client.list({ status: 'applied' }))[0]!.bid).toEqual({ id: bidId, status: 'sent' });
    await app.client(bidsContract).update({ id: bidId, patch: { status: 'lost' } });
    expect((await client.list({ status: 'applied' }))[0]!.bid).toEqual({ id: bidId, status: 'lost' });
  });

  it('links an offer saved by hand to its order through the number in the address', async () => {
    app = createTestApp({ modules: ['gigs', 'bids'] });
    app.http.handler = (url) => (url.startsWith('https://useme.com/pl/jobs/') && !url.includes('page=') ? new Response(useme(146701, 'Strona dla warsztatu', 4)) : new Response('down', { status: 503 }));
    await app.client(gigsContract).refresh();
    const gig = app.ctx.db.prepare("SELECT id, ext_id AS extId FROM gigs WHERE source = 'useme' LIMIT 1").get() as { id: number; extId: string };
    const bids = app.client(bidsContract);
    const hand = await bids.create({ title: 'By hand', platform: 'useme', url: `https://useme.com/pl/jobs/strona-dla-warsztatu,${gig.extId}/` });
    expect(hand.gigId).toBeNull();
    const { bidsService } = await import('@modules/bids/main');
    expect(bidsService(app.ctx).linkGigs()).toBe(1);
    expect((await bids.list({})).find((b) => b.id === hand.id)?.gigId).toBe(gig.id);
    expect(bidsService(app.ctx).linkGigs()).toBe(0);
  });
});

describe('orders read in full by a terminal (29.12)', () => {
  const order = { url: 'https://useme.com/pl/jobs/strona-dla-piekarni,149200/', title: 'Strona dla piekarni', company: 'Anna', budget: '2 000 PLN', offers: 7, postedAt: '2026-12-29T09:00:00Z', fit: true, why: 'лендинг, наш профиль', price: 1400, days: 10 };
  const act = (kind: string, payload: unknown) => app.ctx.actions.propose({ kind, payload, source: 'assistant', note: 'x' });

  it('keeps the verdict, puts what suits us first, learns the owner’s answer, and takes everything back', async () => {
    app = createTestApp({ now: '2026-12-29T12:00:00Z', modules: ['gigs', 'bids'] });
    const client = app.client(gigsContract);
    const done = act('gigs.judge', { orders: [order, { url: 'https://www.oferia.pl/zlecenie/tlumacz-9', title: 'Tłumacz przysięgły', fit: false, why: 'не наша тема' }] });
    expect(done.status).toBe('done');
    expect((await client.list({}))[0]).toMatchObject({ title: 'Strona dla piekarni', source: 'useme', offers: 7, verdict: { fit: true, price: 1400, answer: '' } });
    expect((await client.list({ judged: true })).map((g) => [g.source, g.status])).toEqual([['useme', 'new'], ['oferia.pl', 'skip']]);
    expect(await client.verdicts()).toEqual({ judged: 2, fit: 1, yes: 0, no: 0, waiting: 1, sent: 0, replied: 0 });

    const no = act('gigs.answer', { url: 'https://useme.com/pl/jobs/inny-tytul,149200/', answer: 'no', why: 'мало денег' });
    expect(no.status).toBe('done');
    expect((await client.list({ judged: true })).find((g) => g.source === 'useme')).toMatchObject({ status: 'skip', verdict: { answer: 'no', answerWhy: 'мало денег' } });
    // reading the order again keeps his answer
    act('gigs.judge', { orders: [{ ...order, offers: 12 }] });
    expect((await client.list({ judged: true })).find((g) => g.source === 'useme')).toMatchObject({ offers: 12, verdict: { answer: 'no' } });
    app.ctx.actions.undo(no.id);
    expect((await client.verdicts()).no).toBe(0);
    app.ctx.actions.undo(done.id);
    expect((await client.verdicts()).judged).toBe(0);
    expect(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM gigs').get()).toEqual({ n: 0 });
  });

  it('records an offer that went out once, with its order, so speed and competition are known; an unread order is refused', async () => {
    app = createTestApp({ now: '2026-12-29T12:00:00Z', modules: ['gigs', 'bids'] });
    const bids = app.client(bidsContract);
    const old = await bids.create({ title: 'Saved before', platform: 'useme', url: 'https://useme.com/pl/jobs/149300/' });
    act('gigs.judge', { orders: [order, { ...order, url: 'https://useme.com/pl/jobs/149300/', title: 'Saved before' }] });
    expect((await bids.list({})).find((b) => b.id === old.id)?.gigId).not.toBeNull();
    expect((await app.client(gigsContract).verdicts()).waiting).toBe(1); // the one saved before has its offer already
    const sent = act('gigs.sent', { url: order.url, price: 1400, days: 10 });
    expect(sent.status).toBe('done');
    const bid = (await bids.list({})).find((b) => b.title === 'Strona dla piekarni')!;
    expect(bid).toMatchObject({ platform: 'useme', price: 1400, days: 10, client: 'Anna' });
    expect((await bids.outcomes()).bySpeed.find((r) => r.key === 'до 6 часов')?.sent).toBe(2);
    expect(act('gigs.sent', { url: order.url, price: 1, days: 1 }).status).not.toBe('done');
    expect(act('gigs.sent', { url: 'https://useme.com/pl/jobs/x,140000/', price: 1, days: 1 }).status).not.toBe('done');
    app.ctx.actions.undo(sent.id);
    expect((await bids.list({})).some((b) => b.title === 'Strona dla piekarni')).toBe(false);
    expect((await app.client(gigsContract).list({ judged: true })).find((g) => g.title === 'Strona dla piekarni')?.status).toBe('new');
  });

  it('a judged order outlives the cleaning, and positions stay out of the list of orders', async () => {
    app = createTestApp({ now: '2026-10-01T12:00:00Z', modules: ['gigs'] });
    app.http.handler = () => new Response('down', { status: 503 });
    const client = app.client(gigsContract);
    act('gigs.judge', { orders: [{ ...order, postedAt: '2026-10-01T09:00:00Z', fit: false }] });
    app.ctx.db.prepare("INSERT INTO gigs (source, ext_id, title, url, kind, score, fetched_at) VALUES ('jobicy', '1', 'React Developer', 'https://jobicy.com/1', 'job', 4, '2026-12-01T10:00:00Z')").run();
    app.clock.set('2026-12-01T12:00:00Z');
    await client.refresh();
    expect((await client.verdicts()).judged).toBe(1);
    expect(await client.list({})).toEqual([]);
    expect((await client.list({ everything: true })).map((g) => g.title)).toEqual(['React Developer']);
  });
});

describe('intent leads', () => {
  it('puts a strong fresh Reddit request on the Altar once, with its budget, and leaves stale or weak posts alone', async () => {
    app = createTestApp({ modules: ['gigs', 'altar'] });
    const { intentToAltar, budgetOf } = await import('./intent');
    const now = app.ctx.clock.now().getTime();
    const at = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
    const add = app.ctx.db.prepare(
      "INSERT INTO gigs (source, ext_id, title, company, url, budget, summary, kind, score, status, posted_at, fetched_at) VALUES ('reddit-forhire', ?, ?, '', ?, '', ?, 'request', ?, 'new', ?, ?)",
    );
    add.run('t3_a', 'UI/UX Designer to redesign a music app + website, $700 design budget', 'https://www.reddit.com/r/forhire/comments/a/', 'The product works, the design does not.', 8, at(2), at(1));
    add.run('t3_b', 'Website for my bakery', 'https://www.reddit.com/r/forhire/comments/b/', 'Need it soon.', 8, at(30), at(1));
    add.run('t3_c', 'Chat moderators wanted', 'https://www.reddit.com/r/forhire/comments/c/', '', 2, at(1), at(1));
    expect(intentToAltar(app.ctx)).toBe(1);
    const items = app.ctx.db.prepare('SELECT pipeline, niche, title, body FROM altar_items').all() as { pipeline: string; niche: string; title: string; body: string }[];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ pipeline: 'reddit', niche: 'r/forhire' });
    expect(items[0]!.title).toMatch(/^Отклик на Reddit: UI\/UX Designer/);
    expect(items[0]!.body).toContain('бюджет: $700 ·');
    expect(items[0]!.body).toContain('https://www.reddit.com/r/forhire/comments/a/');
    // the next hourly round does not repeat the card
    expect(intentToAltar(app.ctx)).toBe(0);
    expect(budgetOf('', 'React bug, $1,000 flat', '')).toBe('$1,000 flat');
    expect(budgetOf('', 'Logo for a clinic', 'no budget given')).toBe('не указан');
  });
});

describe('offer draft', () => {
  const order = (title: string, budget = '') => ({ title, summary: '', category: '', budget });
  it('tells the kind of work from the title first', () => {
    expect(offerKindOf(order('Wektoryzacja logo barbera'))).toBe('logo');
    expect(offerKindOf(order('Sklep internetowy dla firmy'))).toBe('shop');
    expect(offerKindOf(order('Skrypt do pobierania danych'))).toBe('automation');
    expect(offerKindOf(order('Strona internetowa dla fotografa'))).toBe('site');
    expect(offerKindOf(order('Pomoc przy czymś'))).toBe('other');
    expect(offerKindOf({ title: 'Montażysta / Motion Designer', summary: 'film z animacjami, skrypt, panel', category: '' })).toBe('other');
  });
  it('prices from the budget range, never at its bottom', () => {
    expect(priceFromBudget('1 000 - 3 000 PLN')).toBe(2200);
    expect(priceFromBudget('500 zł')).toBe(500);
    expect(priceFromBudget('')).toBeNull();
  });
  it('flags what the owner still has to fill in', () => {
    expect(draftOffer(order('Coś niejasnego')).todo.join(' ')).toContain('cena');
    expect(draftOffer(order('Logo dla kawiarni')).todo.join(' ')).toContain('linki');
    expect(draftOffer(order('Strona dla fotografa')).text).toContain('https://shear.pages.dev');
  });
  it('weighs an off-profile title down', () => {
    expect(scoreGig('Copywriter: teksty na strony internetowe', '', 'request')).toBeLessThan(scoreGig('Strona internetowa dla fotografa', '', 'request'));
  });
});

describe('Baza Konkurencyjności (2026-11-05)', () => {
  it('reads the public JSON search: an invitation to send an offer, with its deadline', () => {
    const body = JSON.stringify({ status: 'success', data: { advertisements: [
      { id: 297037, title: 'Zakup strony internetowej z modułem e-commerce', content: '<mark>Strona</mark> ma być responsywna', advertiser_name: 'Firma X', publication_date: '2026-11-04', submission_deadline: '2026-11-13 10:00:00', fulfillment_place: 'Białystok, podlaskie' },
      { title: 'no id' },
    ] } });
    const [g, ...rest] = parseBaza(body);
    expect(rest).toHaveLength(0);
    expect(g!.url).toBe('https://bazakonkurencyjnosci.funduszeeuropejskie.gov.pl/ogloszenia/297037');
    expect(g!.kind).toBe('request');
    expect(g!.summary).toContain('oferty do 2026-11-13 10:00');
    expect(g!.summary).toContain('Strona ma być responsywna');
    expect(parseBaza('not json')).toEqual([]);
  });
});
