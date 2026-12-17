import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '../leads/contract';
import { countryOf, countryOfCity, findCity, NICHES, STATES } from './catalog';
import { finderContract } from './contract';
import { INVITES } from './service';

let app: TestApp;
afterEach(() => app?.close());

const OVERPASS = {
  elements: [
    { tags: { name: 'Old Ink', shop: 'tattoo', website: 'http://oldink.test' } },
    { tags: { name: 'Insta Only Tattoo', shop: 'tattoo', 'contact:instagram': '@instaonly' } },
    { tags: { name: 'Starbucks Coffee', amenity: 'cafe', website: 'http://sbux.test' } },
  ],
};
const PAGE = '<html><head><title>Old Ink</title></head><body>Copyright 2019 wixstatic <a href="mailto:hello@oldink.test">mail</a></body></html>';

describe('lead finder', () => {
  it('knows its cities and niches', () => {
    expect(STATES.filter((s) => countryOf(s) === 'US')).toHaveLength(51);
    expect(STATES.filter((s) => countryOf(s) === 'PL')).toHaveLength(16);
    expect(STATES.filter((s) => countryOf(s) === 'GB')).toHaveLength(12);
    expect(countryOfCity('Leeds, YHR')).toBe('GB');
    expect(countryOfCity('Austin, TX')).toBe('US');
    expect(countryOfCity('Wrocław, DS')).toBe('PL');
    expect(countryOfCity('Nowhere')).toBeNull();
    expect(findCity('Austin, TX')?.city.name).toBe('Austin');
    expect(findCity('Wrocław, DS')?.state.name).toBe('Dolnośląskie');
    // every tile code is unique, so the tile map and the per-region lead count never mix two regions
    expect(new Set(STATES.map((s) => s.code)).size).toBe(STATES.length);
    expect(NICHES.some((n) => n.id === 'tattoo')).toBe(true);
  });

  it('recognises a place that invites offers, in Polish and English', () => {
    for (const yes of ['Zapraszamy do współpracy z naszym studiem', 'Przyjmujemy oferty od agencji', 'We are open to collaboration', 'Business inquiries: hello@x.com']) expect(INVITES.test(yes)).toBe(true);
    for (const no of ['Umów wizytę online', 'Our prices start at 50', 'Współpracujemy z markami premium']) expect(INVITES.test(no)).toBe(false);
  });

  it('finds places in a Polish city and writes the leads in Polish', async () => {
    app = createTestApp({ modules: ['leads', 'finder'] });
    app.http.handler = (url) => (url.includes('overpass') ? Response.json(OVERPASS) : new Response(PAGE));
    const finder = app.client(finderContract);
    const leads = app.client(leadsContract);
    await finder.start({ cities: ['Wrocław, DS'], niches: ['barber'], perCell: 5 });
    for (let i = 0; i < 50 && (await finder.jobs())[0]?.status !== 'done'; i++) await new Promise((r) => setTimeout(r, 50));
    const list = await leads.list({});
    const rows = Array.isArray(list) ? list : (list as { items: { city: string; language: string; niche: string }[] }).items;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]!.city).toBe('Wrocław, DS');
    expect(rows[0]!.language).toBe('pl');
    expect(rows[0]!.niche).toBe('barber');
  });

  it('searches in the background, adds the places worth a message as leads and skips known ones', async () => {
    app = createTestApp({ modules: ['leads', 'finder'] });
    app.http.handler = (url) => (url.includes('overpass') ? Response.json(OVERPASS) : new Response(PAGE));
    const finder = app.client(finderContract);
    const leads = app.client(leadsContract);

    const job = await finder.start({ cities: ['Austin, TX'], niches: ['tattoo'], perCell: 10 });
    expect(job.cellsTotal).toBe(1);
    for (let i = 0; i < 100; i++) {
      const [current] = await finder.jobs();
      if (current?.status === 'done') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const [done] = await finder.jobs();
    expect(done).toMatchObject({ status: 'done', cellsDone: 1, added: 2 });

    const list = await leads.list({});
    expect(list.items.map((l) => l.name).sort()).toEqual(['Insta Only Tattoo', 'Old Ink']);
    expect(list.items.find((l) => l.name === 'Old Ink')).toMatchObject({ channel: 'email', city: 'Austin, TX', niche: 'tattoo studio', language: 'en' });
    expect(list.items.find((l) => l.name === 'Insta Only Tattoo')?.channel).toBe('instagram');
    expect(await finder.coverage()).toEqual({ TX: 2 });

    await finder.start({ cities: ['Austin, TX'], niches: ['tattoo'], perCell: 10 });
    for (let i = 0; i < 100; i++) {
      if ((await finder.jobs())[0]?.status === 'done') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect((await finder.jobs())[0]).toMatchObject({ status: 'done', added: 0 });
  });

  it('adds one lead when a business is listed twice in the same batch (same site, different name)', async () => {
    app = createTestApp({ modules: ['leads', 'finder'] });
    const twice = {
      elements: [
        { tags: { name: 'Raven Ink', shop: 'tattoo', website: 'https://ravenink.test/' } },
        { tags: { name: 'Raven Ink Studio', shop: 'tattoo', website: 'http://www.ravenink.test' } },
      ],
    };
    const page = PAGE.replace('Old Ink', 'Raven Ink').replace('oldink', 'ravenink');
    app.http.handler = (url) => (url.includes('overpass') ? Response.json(twice) : new Response(page));
    const finder = app.client(finderContract);
    await finder.start({ cities: ['Austin, TX'], niches: ['tattoo'], perCell: 10 });
    for (let i = 0; i < 100; i++) {
      if ((await finder.jobs())[0]?.status === 'done') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect((await finder.jobs())[0]).toMatchObject({ status: 'done', added: 1 });
  });

  const runJob = async (finder: ReturnType<typeof app.client<typeof finderContract>>) => {
    await finder.start({ cities: ['Austin, TX'], niches: ['cafe'], perCell: 10 });
    for (let i = 0; i < 100; i++) {
      if ((await finder.jobs())[0]?.status === 'done') break;
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  it('looks at the e-mail domain before calling a place "without a site"', async () => {
    app = createTestApp({ modules: ['leads', 'finder'] });
    const map = {
      elements: [
        { tags: { name: 'Domain Cafe', amenity: 'cafe', email: 'info@domaincafe.test' } },
        { tags: { name: 'Gmail Cafe', amenity: 'cafe', email: 'gmailcafe@gmail.com' } },
        { tags: { name: 'Ghost Cafe', amenity: 'cafe', email: 'hi@ghostcafe.test' } },
      ],
    };
    app.http.handler = (url) => {
      if (url.includes('overpass')) return Response.json(map);
      if (url.includes('domaincafe.test')) return new Response(PAGE);
      throw new Error('fetch failed');
    };
    const finder = app.client(finderContract);
    await runJob(finder);
    const list = (await app.client(leadsContract).list({})).items;
    const domain = list.find((l) => l.name === 'Domain Cafe');
    expect(domain?.url).toContain('domaincafe.test');
    expect(domain?.notes).not.toContain('нет сайта');
    expect(list.find((l) => l.name === 'Gmail Cafe')?.notes).toContain('нет сайта в данных карты');
    expect(list.find((l) => l.name === 'Gmail Cafe')?.notes).toContain('поиск недоступен');
    expect(list.find((l) => l.name === 'Ghost Cafe')?.notes).toContain('по домену почты');
  });

  it('searches the web for a place without a site and takes only a domain that looks like its own', async () => {
    app = createTestApp({ modules: ['leads', 'finder'] });
    const map = {
      elements: [
        { tags: { name: 'Found Bakery', amenity: 'cafe', 'contact:instagram': 'foundbakery' } },
        { tags: { name: 'Lonely Cafe', amenity: 'cafe', 'contact:instagram': 'lonelycafe' } },
      ],
    };
    const results = (hrefs: string[]) => `<html>${hrefs.map((h) => `<a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(h)}">x</a>`).join('')}</html>`;
    app.http.handler = (url) => {
      if (url.includes('overpass')) return Response.json(map);
      if (url.includes('duckduckgo')) {
        return new Response(url.includes('Found') ? results(['https://www.yelp.com/biz/found-bakery', 'https://foundbakery.test/']) : results(['https://www.yelp.com/biz/lonely-cafe', 'https://lonelycafe.wheree.com/menu']));
      }
      return new Response(PAGE);
    };
    const finder = app.client(finderContract);
    await runJob(finder);
    const list = (await app.client(leadsContract).list({})).items;
    expect(list.find((l) => l.name === 'Found Bakery')?.url).toContain('foundbakery.test');
    const lonely = list.find((l) => l.name === 'Lonely Cafe');
    expect(lonely?.url).toContain('instagram.com');
    expect(lonely?.notes).toContain('в поиске');
  });

  it('turns a parked or expired domain into a finding instead of dropping it', async () => {
    app = createTestApp({ modules: ['leads', 'finder'] });
    const map = { elements: [{ tags: { name: 'Parked Cafe', amenity: 'cafe', website: 'http://parked.test', email: 'a@parked.test' } }] };
    app.http.handler = (url) => (url.includes('overpass') ? Response.json(map) : new Response('<html><script>window.onload=function(){window.location.href="/lander"}</script></html>'));
    const finder = app.client(finderContract);
    await runJob(finder);
    const lead = (await app.client(leadsContract).list({})).items.find((l) => l.name === 'Parked Cafe');
    expect(lead?.notes).toContain('сайт-заглушка');
  });

  it('keeps a site with a broken certificate and reads its plain address', async () => {
    app = createTestApp({ modules: ['leads', 'finder'] });
    const map = { elements: [{ tags: { name: 'Cert Cafe', amenity: 'cafe', website: 'https://certcafe.test' } }] };
    app.http.handler = (url) => {
      if (url.includes('overpass')) return Response.json(map);
      if (url.startsWith('https://')) throw Object.assign(new Error('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } });
      return new Response('<html><body>Copyright 2012 <a href="mailto:hi@certcafe.test">m</a></body></html>');
    };
    const finder = app.client(finderContract);
    await runJob(finder);
    const lead = (await app.client(leadsContract).list({})).items.find((l) => l.name === 'Cert Cafe');
    expect(lead?.notes).toContain('сертификат HTTPS не работает');
  });

  it('refuses an empty search', async () => {
    app = createTestApp({ modules: ['leads', 'finder'] });
    await expect(app.client(finderContract).start({ cities: ['Nowhere, ZZ'], niches: ['tattoo'], perCell: 5 })).rejects.toThrow();
  });
});

describe('lead finder: whose contacts these are', () => {
  it('ignores font-licence e-mails in styles and widget addresses, keeps structured data and the own Instagram/Facebook', async () => {
    const page = `<html><head><style>@font-face{font-family:Raleway}
/* Copyright (c) 2010, Matt McInerney (matt@pixelspread.example), Pablo Impallari (type.designer@gmail.com) */</style>
<script type="application/ld+json">{"@type":"LocalBusiness","email":"orders@oldink.test"}</script>
<script>var cfg={support:"help@widget.example"}</script></head>
<body>Copyright 2019 <a href="mailto:tracy@booksy.com">Booksy</a>
<a href="https://instagram.com/wix">wix</a> <a href="https://instagram.com/oldink_austin">ig</a>
<a href="https://facebook.com/sharer/sharer.php?u=x">share</a> <a href="https://www.facebook.com/OldInkTattoo">fb</a></body></html>`;
    app = createTestApp({ modules: ['leads', 'finder'] });
    app.http.handler = (url) => (url.includes('overpass') ? Response.json({ elements: [OVERPASS.elements[0]] }) : new Response(page));
    const finder = app.client(finderContract);
    await finder.start({ cities: ['Austin, TX'], niches: ['tattoo'], perCell: 10 });
    for (let i = 0; i < 100; i++) {
      if ((await finder.jobs())[0]?.status === 'done') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const [lead] = (await app.client(leadsContract).list({})).items;
    expect(lead?.contact).toContain('orders@oldink.test');
    expect(lead?.contact).toContain('instagram.com/oldink_austin');
    expect(lead?.contact).toContain('facebook.com/OldInkTattoo');
    expect(lead?.contact).not.toMatch(/impallari|pixelspread|booksy|widget\.example|instagram\.com\/wix\b/);
  });
});

describe('finder keeps the US letter queue fed (2026-11-04)', () => {
  it('searches the next city for booking niches when the queue is low, each pair once, never two jobs at a time', async () => {
    app = createTestApp({ modules: ['leads', 'finder'] });
    app.http.handler = (url) => (url.includes('overpass') ? Response.json({ elements: [] }) : new Response(''));
    const { finderService } = await import('./main');
    const svc = finderService(app.ctx);
    const first = svc.autoFill();
    expect(first).not.toBeNull();
    expect(svc.autoFill()).toBeNull(); // one job at a time
    for (let i = 0; i < 400 && svc.list()[0]?.status !== 'done'; i++) await new Promise((r) => setTimeout(r, 50));
    const second = svc.autoFill();
    expect(second).not.toBeNull();
    expect(second!.id).not.toBe(first!.id); // the same city, the next six niches
    const cells = (app.ctx.db.prepare('SELECT COUNT(*) AS n FROM finder_auto').get() as { n: number }).n;
    expect(cells).toBe(12);
  }, 60_000);

  it('a cell the busy map server refused is searched once more, and only once', async () => {
    app = createTestApp({ modules: ['leads', 'finder'] });
    app.http.handler = (url) => (url.includes('overpass') ? Response.json({ elements: [] }) : new Response(''));
    const { finderService } = await import('./main');
    const svc = finderService(app.ctx);
    const first = svc.autoFill()!;
    svc.cancel(first.id);
    const [cell] = (app.ctx.db.prepare('SELECT cell FROM finder_auto ORDER BY cell').all() as { cell: string }[]).map((r) => r.cell);
    for (let i = 0; i < 400 && svc.list()[0]?.status !== 'cancelled'; i++) await new Promise((r) => setTimeout(r, 50));
    const at = () => (app.ctx.db.prepare('SELECT at FROM finder_auto WHERE cell = ?').get(cell) as { at: string }).at;
    app.ctx.db.prepare("UPDATE finder_auto SET at = 'retry ' || at WHERE cell = ?").run(cell);
    expect(svc.autoFill()).not.toBeNull();
    expect(at()).toMatch(/^again /);
  }, 60_000);

  it('a queue of leads that already got their letter is no queue: the finder still searches (21.11)', async () => {
    app = createTestApp({ modules: ['leads', 'finder', 'agents'] });
    app.http.handler = (url) => (url.includes('overpass') ? Response.json({ elements: [] }) : new Response(''));
    const db = app.ctx.db;
    const at = '2026-11-20T10:00:00Z';
    const add = db.prepare(
      "INSERT INTO leads (name, channel, contact, city, language, status, screen_state, email_state, search_text, created_at, updated_at) VALUES (?, 'email', ?, 'Austin, TX', 'en', 'queued', 'strong', 'ok', '', ?, ?)",
    );
    const letter = db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', 'us.2', ?, 'x@x.test', 's', 'b', ?, '', ?)");
    for (let i = 0; i < 35; i++) {
      const id = Number(add.run(`Cafe ${i}`, `c${i}@x.test`, at, at).lastInsertRowid);
      letter.run(id, i % 2 ? 'sent' : 'skipped', at);
    }
    const { finderService } = await import('./main');
    expect(finderService(app.ctx).autoFill()).not.toBeNull();
  }, 30_000);

  it('counts the stock of first letters: never written, strong reason, no letter of theirs anywhere (21.11)', async () => {
    app = createTestApp({ modules: ['leads', 'finder', 'agents'] });
    const db = app.ctx.db;
    const at = '2026-11-20T10:00:00Z';
    const add = db.prepare(
      "INSERT INTO leads (name, channel, contact, city, language, status, screen_state, email_state, last_contact_on, search_text, created_at, updated_at) VALUES (?, 'email', ?, 'Austin, TX', 'en', ?, ?, ?, ?, '', ?, ?)",
    );
    const ok = (name: string) => Number(add.run(name, `${name}@x.test`, 'queued', 'strong', 'ok', null, at, at).lastInsertRowid);
    ok('a');
    ok('b');
    const sent = ok('c');
    db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', 'us.2', ?, 'x@x.test', 's', 'b', 'held', '', ?)").run(sent, at);
    add.run('weak', 'w@x.test', 'new', 'weak', 'ok', null, at, at);
    add.run('bad', 'z@x.test', 'queued', 'strong', 'bad', null, at, at);
    add.run('written', 'y@x.test', 'sent', 'strong', 'ok', '2026-11-19', at, at);
    // strong but out of the queue = a writer took it out (a builder site, its own «no»): not stock
    add.run('taken out', 't@x.test', 'new', 'strong', 'ok', null, at, at);
    const { writableFirstLetters } = await import('../leads/supply');
    expect(writableFirstLetters(db, 'en')).toBe(2);
    expect(writableFirstLetters(db, 'pl')).toBe(0);
  }, 30_000);
});
