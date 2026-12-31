import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { osintContract } from '../contract';
import { adOf } from './ad';
import { akin, bearsFirm, cluesOf, likelySites, namesake } from './clues';

// every made-up name «resolves» to one public address, so that no test asks a real name server
vi.mock('node:dns/promises', () => {
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  return { lookup, default: { lookup } };
});

const NIP = '1234563218'; // a made-up number whose control digit is right
let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const brief = (text: string) => cluesOf(text).map((c) => `${c.query}${c.sure ? '' : '?'}`);

describe('osint: whose an ad is, by its words', () => {
  it('a number comes first, then the mail and the site; one of a kind is sure', () => {
    expect(brief(`Kontakt: biuro@stolarnia.example.pl, www.stolarnia.example.pl, NIP 123-456-32-18`)).toEqual([`NIP ${NIP}`, 'stolarnia.example.pl']);
  });

  it('two sites, or a site shown as an example, are asked about', () => {
    expect(brief('Strona podobna do meble-wzorcowe.pl')).toEqual(['meble-wzorcowe.pl?']);
    expect(brief('Mamy sklep-a.pl oraz sklep-b.pl')).toEqual(['sklep-a.pl?', 'sklep-b.pl?']);
    expect(brief('Zapraszamy na nasza-firma.pl')).toEqual(['nasza-firma.pl']);
  });

  it('boards, tools, free mail and words with a dot are not a firm', () => {
    expect(brief('Projekt w figma.com, zdjęcia na drive.google.com, pisz: jan@gmail.com, oferta na www.olx.pl')).toEqual([]);
    expect(brief('Gotowy projekt.co dalej? plik index.html, node.js')).toEqual([]);
  });

  it('a nickname or a person is not taken for a firm', () => {
    for (const name of ['daniel', 'Jan Kowalski', 'marta_90', '']) expect(bearsFirm(name)).toBe(false);
    for (const name of ['Dębina sp. z o.o.', 'Example GmbH', 'Agencja Przykład', 'Studio Demo', 'przyklad.pl']) expect(bearsFirm(name)).toBe(true);
  });

  it('a found site must sound like the name', () => {
    expect(akin('stolarnia-debina.pl', 'Stolarnia Dębina sp. z o.o.')).toBe(true);
    expect(akin('debina.pl', 'Stolarnia Dębina')).toBe(true);
    expect(akin('katalog-firm.pl', 'Stolarnia Dębina')).toBe(false);
    expect(akin('sklep.debina.com.pl', 'Dębina s.c.')).toBe(true);
  });
});

describe('osint: one name in two spellings', () => {
  it('the legal form and the capitals do not make another firm; a stranger is not offered', () => {
    expect(namesake('Demo Labs', 'DEMO LABS SP. Z O.O.')).toBe('same');
    expect(namesake('Example GmbH', 'Schoner Example GmbH')).toBe('near');
    expect(namesake('Example GmbH', 'Prisma GmbH')).toBe('');
  });

  it('knows the addresses a firm of such a name would take first', () => {
    expect(likelySites('Demo Labs sp. z o.o.')).toEqual(['demolabs.pl', 'demolabs.com', 'demo-labs.pl', 'demo-labs.com']);
    expect(likelySites('Example GmbH')).toEqual(['example.de', 'example.com']);
    expect(likelySites('NIS#1 S.A.')).toEqual(['nis1.pl', 'nis1.com']);
    expect(likelySites('AB')).toEqual([]);
  });
});

const ld = (v: unknown) => `<script type="application/ld+json">${JSON.stringify(v)}</script>`;
const olxPage = (job: unknown) => `<title>Oferta</title>${ld({ '@type': 'JobPosting', title: 'Grafik', hiringOrganization: { '@type': 'Organization', name: 'confidential' } })}<script>window.__PRERENDERED_STATE__= ${JSON.stringify(JSON.stringify({ jobAd: { job } }))};</script>`;

describe('osint: whose an ad is, by its page', () => {
  it('the described form names the firm; a link back to the board is not its site', () => {
    const page = (sameAs: string) => ld({ '@graph': [{ '@type': 'JobPosting', title: 'Dev &amp; Ops', description: '<p>Praca</p>', hiringOrganization: { name: 'Demo S.A.', sameAs } }] });
    expect(adOf(page('https://demo.example.com/about'))).toEqual({ title: 'Dev & Ops', firm: 'Demo S.A.', site: 'demo.example.com', text: 'Praca', posting: true });
    expect(adOf(page('https://www.praca.pl/1,demo.html')).site).toBe('');
  });

  it('OLX: a business is read out of the page when the form hides it, a private person never is', () => {
    const job = { isBusiness: true, description: '<p>Szukamy "grafika" \\ od zaraz</p>', contact: { name: 'Demo GmbH' }, employer: { companyName: null } };
    expect(adOf(olxPage(job))).toMatchObject({ title: 'Grafik', firm: 'Demo GmbH', text: 'Szukamy "grafika" \\ od zaraz' });
    expect(adOf(olxPage({ ...job, contact: { name: 'Anna' } })).firm).toBe('');
    expect(adOf(olxPage({ ...job, isBusiness: false })).firm).toBe('');
  });

  it('a page that is broken or empty is an ad without a firm', () => {
    for (const html of ['', '<script>window.__PRERENDERED_STATE__= "', `<script type="application/ld+json">{</script>`]) expect(adOf(html)).toMatchObject({ firm: '', site: '', posting: false });
  });
});

describe('osint: «Проверить фирму»', () => {
  const boot = (pages: Record<string, string | number>) => {
    app = createTestApp({ now: '2026-12-31T12:00:00.000Z' });
    const asked: string[] = [];
    app.http.handler = (async (url: string) => {
      asked.push(url);
      const hit = Object.keys(pages).find((k) => url.includes(k));
      const page = hit === undefined ? 404 : pages[hit]!;
      return typeof page === 'number' ? new Response('', { status: page }) : new Response(page, { headers: { 'content-type': 'text/html' } });
    }) as never;
    const add = app.ctx.db.prepare("INSERT INTO gigs (source, ext_id, title, company, url, budget, summary, kind, score, status, posted_at, fetched_at) VALUES (?, ?, ?, ?, ?, '', ?, 'job', 3, 'new', ?, ?)");
    const gig = (source: string, company: string, summary = '') => {
      const n = asked.length + Math.random();
      const at = '2026-12-31T10:00:00.000Z';
      return Number(add.run(source, String(n), `Order ${company}`, company, `https://board.example.com/${source}/${n}`, summary, at, at).lastInsertRowid);
    };
    return { osint: app.client(osintContract), gig, asked };
  };
  const nameless = { found: null, choices: [] };

  it('only an order with something to check has the button', async () => {
    const { osint, gig } = boot({});
    const [job, nick, site] = [gig('jobicy', 'Demo Labs'), gig('useme', 'daniel', 'Potrzebuję logo'), gig('useme', 'daniel', 'Moja strona to stara-strona.pl')];
    expect((await osint.firms({ gigIds: [job, nick, site, 999] })).map((m) => m.gigId).sort()).toEqual([job, site].sort());
    expect(await osint.firms({ gigIds: [] })).toEqual([]);
  });

  it('a site in the order leads straight to the dossier, which stays with the order', async () => {
    const { osint, gig } = boot({});
    const id = gig('useme', 'daniel', 'Moja strona to stara-strona.pl');
    const { found } = await osint.askFirm({ gigId: id });
    expect(found).toMatchObject({ kind: 'site', query: 'stara-strona.pl' });
    expect(await osint.firms({ gigIds: [id] })).toMatchObject([{ gigId: id, case: { id: found!.id } }]);
    const full = await osint.openCase({ id: found!.id });
    expect(full.ads).toMatchObject([{ title: 'Order daniel' }]);
    // the order itself is not «we have met them before», neither now nor when the dossier is made anew
    expect([...full.facts, ...(await osint.recheck({ id: found!.id })).facts].filter((f) => f.key === 'own.gig')).toEqual([]);
    await osint.remove({ id: found!.id });
    expect(await osint.firms({ gigIds: [id] })).toMatchObject([{ case: null }]);
  });

  it('a client who signs with his address is that site', async () => {
    const { osint, gig } = boot({});
    expect((await osint.askFirm({ gigId: gig('useme', 'demo-sklep.pl') })).found).toMatchObject({ kind: 'site', query: 'demo-sklep.pl' });
  });

  it('a bare name is asked about, never guessed; the choice is kept with the order', async () => {
    const gleif = JSON.stringify({ data: [{ id: 'X', attributes: { entity: { legalName: { name: 'DEMO LABS SP. Z O.O.' }, legalAddress: { city: 'Opole', country: 'PL' }, registeredAt: { id: 'RA000484' }, registeredAs: '0000012345' } } }] });
    const { osint, gig } = boot({ 'api.gleif.org': gleif, '//demolabs.pl': '<title>Demo Labs, studio</title>', '//demolabs.com': '<title>demolabs.com is for sale</title>' });
    const id = gig('jobicy', 'Demo Labs');
    const answer = await osint.askFirm({ gigId: id });
    expect(answer).toMatchObject({ found: null, firm: 'Demo Labs' });
    // the register's exact name first, then the address that is the name; one put up for sale is nobody's
    expect(answer.choices).toMatchObject([{ why: 'register', query: 'KRS 0000012345' }, { why: 'address', query: 'demolabs.pl', title: 'Demo Labs, studio' }]);
    const picked = await osint.pickFirm({ query: 'KRS 0000012345', gigId: id });
    expect((await osint.firms({ gigIds: [id] }))[0]!.case!.id).toBe(picked.id);
  });

  it('a search that refused is told apart from «there is nobody»', async () => {
    const refusing = { 'duckduckgo.com': 429, 'search.brave.com': 429, 'bing.com': 429 };
    const { osint, gig } = boot(refusing);
    expect(await osint.askFirm({ gigId: gig('jobicy', 'Demo Labs') })).toMatchObject({ ...nameless, silent: true });
  });

  it('a link to an ad is read as the ad, a link to an ordinary page as the site', async () => {
    const posting = (org: object) => ld({ '@type': 'JobPosting', title: 'Grafik', hiringOrganization: org });
    const { osint } = boot({
      'olx.pl/oferta/7': posting({ name: 'Demo', sameAs: 'https://demo-firma.pl' }),
      'olx.pl/oferta/8': posting({ name: 'confidential' }),
      'inna-firma.pl/kariera': posting({ name: 'Inna' }),
      'inna-firma.pl/kontakt': '<title>Kontakt</title>',
    });
    const url = 'https://www.olx.pl/oferta/7';
    const ad = await osint.askFirm({ text: url });
    expect(ad).toMatchObject({ title: 'Grafik', firm: 'Demo', url, found: { kind: 'site', query: 'demo-firma.pl' } });
    expect((await osint.openCase({ id: ad.found!.id })).ads).toEqual([{ url, title: 'Grafik' }]);
    // the board hides who it is: nothing is guessed, and the board itself is not taken for the firm
    expect(await osint.askFirm({ text: 'https://www.olx.pl/oferta/8' })).toMatchObject({ ...nameless, firm: '', closed: false });
    // a vacancy on a firm's own site, and its ordinary page: both are that firm
    for (const page of ['kariera', 'kontakt']) expect((await osint.askFirm({ text: `https://inna-firma.pl/${page}` })).found).toMatchObject({ query: 'inna-firma.pl' });
  });

  it('a board that lets only people in is said to be closed and is not asked again; its words may be pasted', async () => {
    const { osint, asked } = boot({ 'useme.com': 403 });
    const url = 'https://useme.com/pl/jobs/logo,1/';
    app!.ctx.state.set('site.wall.useme', '2026-12-30T00:00:00.000Z');
    expect(await osint.askFirm({ text: url })).toMatchObject({ ...nameless, closed: true, url });
    expect(asked.filter((u) => u.includes('useme'))).toEqual([]);
    const { found } = await osint.askFirm({ text: `Zlecenie na logo dla firmy.\nKontakt: biuro@demo-firma.pl`, url });
    expect((await osint.openCase({ id: found!.id })).ads).toMatchObject([{ url }]);
  });
});
