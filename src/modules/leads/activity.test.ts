import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from './contract';
import { activityLine, activityOf, shopifyProducts, signalsOf, sitemapFreshness } from './signals';
import { LeadsService, readCandidates } from './service';
import { readOnlyView } from '@main/db/readonly';

let app: TestApp;
afterEach(() => app?.close());

/*
 * «нужны те, кому сайт реально нужен и кто сайтом пользуется». 90 US letters went to cafés and bakeries
 * with 0 replies; the queue now puts first the businesses that use their site: real traffic (Google CrUX), paid ads,
 * a shop or ordering on the site, upkeep.
 */
const SHOP = `<html><head>
<script src="https://cdn.shopify.com/s/files/1/theme.js"></script>
<script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC123"></script>
<script src="https://static.klaviyo.com/onsite/js/klaviyo.js"></script>
<script src="https://embed.tawk.to/123/default"></script>
</head><body><h1>Candle Co</h1><p>${'Hand poured candles. '.repeat(30)}</p></body></html>`;

const CAFE = `<html><body><h1>Corner Cafe</h1><p>${'Coffee and cake. '.repeat(30)}</p><a href="https://www.toasttab.com/online/corner-cafe">Order online</a></body></html>`;

describe('how much a business uses its site', () => {
  it('reads a shop, analytics, an e-mail capture, a chat and online ordering from the page', () => {
    const s = signalsOf(SHOP, null);
    expect(s.store).toBe('Shopify');
    expect(s.analytics).toBe(true);
    expect(s.newsletter).toBe(true);
    expect(s.chat).toBe(true);
    expect(s.ordering).toBeNull();
    const c = signalsOf(CAFE, null);
    expect(c.ordering).toBe('Toast');
    expect(c.store).toBeNull();
    expect(c.analytics).toBe(false);
  });

  it('scores traffic highest, then ads, then selling through the site and upkeep', () => {
    const today = new Date('2026-12-01T00:00:00Z');
    const base = signalsOf(SHOP, null);
    const quiet = activityOf({ ...signalsOf(CAFE, null), ordering: null }, today);
    expect(quiet.score).toBe(0);
    const busy = activityOf({ ...base, traffic: 'yes', googleAds: true, products: 42, fresh: '2026-11-20' }, today);
    // traffic 4 + Google ads 3 + shop 2 (+1 for 20+ products) + newsletter 1 + analytics 1 + chat 1 + fresh 2
    expect(busy.score).toBe(15);
    expect(busy.why.join('; ')).toMatch(/живой трафик/);
    expect(activityLine({ ...signalsOf(CAFE, null), ordering: null, traffic: 'no' }, today)).toMatch(/нет данных о посещениях/);
    // a home page that did not answer us says nothing about itself, but Google's traffic and the sitemap still count
    expect(activityOf({ ...base, words: -1 }).score).toBe(0);
    expect(activityOf({ ...base, words: -1, traffic: 'yes', fresh: '2026-11-19' }, today).score).toBe(6);
  });

  it('reads the newest date of a sitemap and a Shopify catalogue', () => {
    const today = new Date('2026-12-01T00:00:00Z');
    expect(sitemapFreshness('<url><lastmod>2025-03-01</lastmod></url><url><lastmod>2026-11-02T10:00:00+00:00</lastmod></url><url><lastmod>2031-01-01</lastmod></url>', today)).toBe('2026-11-02');
    expect(sitemapFreshness('<urlset></urlset>', today)).toBeNull();
    expect(shopifyProducts(JSON.stringify({ products: [{ updated_at: '2026-10-01T00:00:00Z' }, { updated_at: '2026-11-25T08:00:00Z' }] }))).toEqual({ products: 2, fresh: '2026-11-25' });
    expect(shopifyProducts('<html>not json</html>')).toBeNull();
  });
});

describe('the activity pass and the letter queue', () => {
  const detail = JSON.stringify({ problems: ['broken_links'], builder: null, year: null, reachable: true, checkAlive: false });

  it('asks CrUX, the sitemap and the Shopify catalogue once per lead and writes one «активность» line', async () => {
    app = createTestApp({ now: '2026-12-01T10:00:00', modules: ['leads'] });
    app.ctx.secrets.set('pagespeed.key', 'test-key');
    const leads = app.client(leadsContract);
    const lead = await leads.create({ name: 'Candle Co', channel: 'email', url: 'https://candle.example/', contact: 'hi@candle.example', city: 'Austin, TX', niche: 'gift shop', language: 'en' });
    app.ctx.db.prepare("UPDATE leads SET screen_state = 'strong', screen_score = 5, screen_detail = ? WHERE id = ?").run(detail, lead.id);
    app.http.handler = (url, init) => {
      if (url.includes('chromeuxreport')) return JSON.parse(String(init?.body)).origin === 'https://candle.example' ? new Response('{}', { status: 200 }) : new Response('{}', { status: 404 });
      if (url.endsWith('/sitemap.xml')) return new Response('<urlset><url><lastmod>2026-11-28</lastmod></url></urlset>');
      if (url.includes('/products.json')) return new Response(JSON.stringify({ products: Array.from({ length: 25 }, () => ({ updated_at: '2026-11-30T00:00:00Z' })) }));
      return new Response('', { status: 404 });
    };
    const svc = new LeadsService(app.ctx);
    expect(await svc.site.activityBatch(5, async () => signalsOf(SHOP, null))).toBe(1);
    // once: the next pass has nothing left
    expect(await svc.site.activityBatch(5, async () => signalsOf(SHOP, null))).toBe(0);
    const got = (await leads.get({ id: lead.id })).lead;
    expect(got.signals?.traffic).toBe('yes');
    expect(got.signals?.products).toBe(25);
    expect(got.signals?.fresh).toBe('2026-11-30');
    expect(got.notes.match(/^активность \d+:/gm)).toHaveLength(1);
    expect(got.notes).toMatch(/Shopify, товаров 25/);
  });

  it('without the CrUX API on the key: one warning, no traffic stored, the rest still read', async () => {
    app = createTestApp({ now: '2026-12-01T10:00:00', modules: ['leads'] });
    app.ctx.secrets.set('pagespeed.key', 'test-key');
    const leads = app.client(leadsContract);
    const a = await leads.create({ name: 'A', channel: 'email', url: 'https://a.example/', contact: 'a@a.example', city: 'Austin, TX', language: 'en' });
    const b = await leads.create({ name: 'B', channel: 'email', url: 'https://b.example/', contact: 'b@b.example', city: 'Austin, TX', language: 'en' });
    app.ctx.db.prepare("UPDATE leads SET screen_state = 'strong', screen_score = 5, screen_detail = ?").run(detail);
    let crux = 0;
    app.http.handler = (url) => {
      if (url.includes('chromeuxreport')) return (crux += 1), new Response('{"error":{"status":"PERMISSION_DENIED","message":"Chrome UX Report API has not been used in project"}}', { status: 403 });
      return new Response('', { status: 404 });
    };
    const svc = new LeadsService(app.ctx);
    expect(await svc.site.activityBatch(5, async () => signalsOf(SHOP, null))).toBe(2);
    expect(crux).toBe(1);
    for (const id of [a.id, b.id]) expect((await leads.get({ id })).lead.signals?.traffic).toBeUndefined();
  });

  it('the letter queue writes first to the business that uses its site', async () => {
    app = createTestApp({ now: '2026-12-01T10:00:00', modules: ['leads'] });
    const leads = app.client(leadsContract);
    const dead = await leads.create({ name: 'Dead Site Bakery', channel: 'email', url: 'https://dead.example/', contact: 'd@dead.example', city: 'Austin, TX', language: 'en' });
    const busy = await leads.create({ name: 'Busy Boutique', channel: 'email', url: 'https://busy.example/', contact: 'b@busy.example', city: 'Austin, TX', language: 'en' });
    const signals = { ...signalsOf(SHOP, null), traffic: 'yes', googleAds: true, activityAt: '2026-12-01' };
    app.ctx.db.prepare("UPDATE leads SET status = 'queued', screen_state = 'strong', screen_score = 8, screen_detail = ? WHERE id = ?").run(detail, dead.id);
    app.ctx.db.prepare("UPDATE leads SET status = 'queued', screen_state = 'strong', screen_score = 4, screen_detail = ? WHERE id = ?").run(JSON.stringify({ ...JSON.parse(detail), signals }), busy.id);
    const pr = Object.fromEntries(readCandidates(readOnlyView(app.ctx.db)).map((c) => [c.id, c.priority]));
    expect(pr[busy.id]).toBeGreaterThan(pr[dead.id]!);
    // the queue's own pick (the client's `next` also re-checks the site, which a test cannot reach)
    expect(new LeadsService(app.ctx).next([]).lead?.id).toBe(busy.id);
  });

  it('a new look at the site keeps what only the activity pass knows', async () => {
    app = createTestApp({ now: '2026-12-01T10:00:00', modules: ['leads'] });
    const leads = app.client(leadsContract);
    const lead = await leads.create({ name: 'Busy Boutique', channel: 'email', url: 'https://busy.example/', contact: 'b@busy.example', city: 'Austin, TX', language: 'en' });
    const signals = { ...signalsOf(SHOP, null), traffic: 'yes', fresh: '2026-11-28', products: 30, activityAt: '2026-12-01' };
    app.ctx.db.prepare("UPDATE leads SET screen_state = 'strong', screen_score = 5, screen_detail = ? WHERE id = ?").run(JSON.stringify({ ...JSON.parse(detail), signals }), lead.id);
    const svc = new LeadsService(app.ctx, undefined, async (url) => ({ url, problems: ['broken_links'], builder: null, year: null, finding: 'a link opens «Page not found»', signals: signalsOf(SHOP, null) }));
    await svc.site.analyzeSite(lead.id);
    const got = (await leads.get({ id: lead.id })).lead.signals;
    expect(got?.traffic).toBe('yes');
    expect(got?.products).toBe(30);
    expect(got?.store).toBe('Shopify');
  });

  it('without CrUX, PageSpeed tells the traffic (two a pass), and the leads looked at before get it later, one line each', async () => {
    app = createTestApp({ now: '2026-12-01T10:00:00', modules: ['leads'] });
    app.ctx.secrets.set('pagespeed.key', 'test-key');
    const leads = app.client(leadsContract);
    const ids: number[] = [];
    for (const n of ['A', 'B', 'C']) ids.push((await leads.create({ name: n, channel: 'email', url: `https://${n.toLowerCase()}.example/`, contact: `x@${n.toLowerCase()}.example`, city: 'Austin, TX', language: 'en' })).id);
    app.ctx.db.prepare("UPDATE leads SET screen_state = 'strong', screen_score = 5, screen_detail = ?").run(detail);
    let crux = 0;
    let psi = 0;
    app.http.handler = (url) => {
      if (url.includes('chromeuxreport')) return (crux += 1), new Response('{"error":{"status":"PERMISSION_DENIED"}}', { status: 403 });
      if (url.includes('pagespeedonline')) return (psi += 1), Response.json(url.includes('a.example') ? { originLoadingExperience: { metrics: { LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2100 } } } } : { lighthouseResult: {} });
      return new Response('', { status: 404 });
    };
    const svc = new LeadsService(app.ctx);
    expect(await svc.site.activityBatch(5, async () => signalsOf(SHOP, null))).toBe(3);
    expect(crux).toBe(1);
    expect(psi).toBe(2);
    const got = async (id: number) => (await leads.get({ id })).lead;
    expect((await got(ids[0]!)).signals?.traffic).toBe('yes');
    expect((await got(ids[1]!)).signals?.traffic).toBe('no');
    expect((await got(ids[2]!)).signals?.traffic).toBeUndefined();
    // the next pass: CrUX is still resting, PageSpeed fills the one left; its «активность» line is replaced, not doubled
    expect(await svc.site.activityBatch(5, async () => signalsOf(SHOP, null))).toBe(1);
    expect(crux).toBe(1);
    const c = await got(ids[2]!);
    expect(c.signals?.traffic).toBe('no');
    expect(c.notes.match(/^активность/gm)).toHaveLength(1);
    // six hours later CrUX is asked again
    app.clock.advanceMinutes(6 * 60 + 1);
    app.ctx.db.prepare("UPDATE leads SET screen_detail = ? WHERE id = ?").run(detail, ids[0]!);
    await svc.site.activityBatch(5, async () => signalsOf(SHOP, null));
    expect(crux).toBe(2);
  });
});
