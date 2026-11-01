import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '../leads/contract';
import { countryOf, findCity, NICHES, STATES } from './catalog';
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
