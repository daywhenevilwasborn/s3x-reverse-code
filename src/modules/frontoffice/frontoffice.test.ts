import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '../leads/contract';
import { frontofficeContract } from './contract';
import { callSheet, domainRoot, isDirectory, mentioned, namesIn, needScore, pitchOf, readHomepage, offerOf, gapsOf, signalsSeen } from './logic';
import frontofficeModule, { askBackoff } from './main';
import { BUSY_TEXT, FrontOfficeService, nextAskIn, quotaOf } from './service';

let app: TestApp;
afterEach(() => app?.close());

const ANSWER = `For urgent carpet cleaning tonight in Tampa, Florida, here are some local companies:

- **Same Day Carpet Cleaning Service** (Open 24 hours, offers same-day service)
- **HydraGlow Carpet Cleaning Tampa Bay** (24/7 emergency service)
- **General Facility Care (GFC Tampa Bay)** (24/7 rapid response)
1. Bay Area Steam Pros – family owned
**Note:** call ahead.`;

describe('front office: reading an AI answer', () => {
  it('takes the bold names and list heads, drops notes and duplicates', () => {
    const names = namesIn(ANSWER);
    expect(names).toContain('Same Day Carpet Cleaning Service');
    expect(names).toContain('HydraGlow Carpet Cleaning Tampa Bay');
    expect(names).toContain('Bay Area Steam Pros');
    expect(names.some((n) => /^note/i.test(n))).toBe(false);
    expect(new Set(names).size).toBe(names.length);
  });

  it('matches a company by its telling words or its domain, never by the city or the service alone', () => {
    const names = namesIn(ANSWER);
    expect(mentioned({ name: 'HydraGlow Carpet Cleaning', website: 'https://hydraglowtampa.com/' }, names, ANSWER, [], 'Tampa')).toBe(true);
    expect(mentioned({ name: 'Zerosoil Tampa', website: 'https://zerosoil.com/' }, names, ANSWER, ['https://www.zerosoil.com/tampa'], 'Tampa')).toBe(true);
    expect(mentioned({ name: 'Trent Carpet Cleaning', website: 'https://tcc-fl.com/' }, names, ANSWER, [], 'Tampa')).toBe(false);
    expect(mentioned({ name: 'Sunbeam Rug Care', website: 'https://sunbeamrugs.com/' }, names, ANSWER, [], 'Tampa')).toBe(false);
    expect(domainRoot('https://www.hydra-glow.com/x')).toBe('hydraglow');
  });

  it('keeps directories and chains out of the companies to call', () => {
    expect(isDirectory('https://www.yelp.com/biz/x')).toBe(true);
    expect(isDirectory('https://www.stanleysteemer.com/tampa')).toBe(true);
    expect(isDirectory('https://www.myflorida.gov/')).toBe(true);
    expect(isDirectory('https://sunbeamrugs.com/')).toBe(false);
  });
});

const PAGE = `<html><head><title>Carpet Cleaning Tampa | Sunbeam Rug Care</title>
<script type="application/ld+json">{"@type":"LocalBusiness"}</script></head>
<body><a href="tel:+1 (813) 555-0142">Call</a> <a href="mailto:info@sunbeamrugs.com">mail</a>
<p>Family owned since 2009. Frequently asked questions below.</p></body></html>`;

describe('front office: a homepage', () => {
  it('reads the brand from the title, the phone, the e-mail and the signals', () => {
    const h = readHomepage(PAGE, 'https://sunbeamrugs.com/');
    expect(h.name).toBe('Sunbeam Rug Care');
    expect(h.phone).toBe('(813) 555-0142');
    expect(h.email).toBe('info@sunbeamrugs.com');
    expect(h.signals).toMatchObject({ h24: false, booking: false, chat: false, schema: true, faq: true, answering: false });
  });

  it('keeps apostrophes in the name, skips junk titles, and falls back to the domain', () => {
    expect(readHomepage(`<meta property="og:site_name" content="Hobb's Carpet Cleaning" /><title>Hobb&#8217;s | Tampa</title><a href="tel:8135550000">`, 'https://hobbscarpetcleaning.com/').name).toBe("Hobb's Carpet Cleaning");
    expect(readHomepage('<title>Home - AGM Carpet Services</title>', 'https://agm.com/').name).toBe('AGM Carpet Services');
    const junk = readHomepage('<title>Testimonial Slider</title>', 'https://halverns-best-tampa.com/');
    expect(junk.nameSure).toBe(false);
    expect(junk.name).toBe('Halverns Best Tampa');
    expect(mentioned({ name: 'Halverns Best Tampa', website: 'https://halvernsbestcleaningtampa.com/' }, ["Halvern's Best Carpet Cleaning"], '', [], 'Tampa')).toBe(true);
  });

  it('sees an answering service the site promises in words, not only a vendor widget', () => {
    const html = (t: string) => `<html><body><h1>Copper Plumbing</h1><p>${t}</p></body></html>`;
    expect(readHomepage(html('Emergency Line: 24/7 live answer — never voicemail'), 'https://x.com/').signals.answering).toBe(true);
    expect(readHomepage(html('A real person answers every call.'), 'https://x.com/').signals.answering).toBe(true);
    expect(readHomepage(html('Call us for a free estimate.'), 'https://x.com/').signals.answering).toBe(false);
  });

  it('weighs need: left out by AI and closed at night is the best call; an answering service lowers it', () => {
    const s = { h24: false, booking: false, chat: false, answering: false, schema: false, faq: false };
    expect(needScore(3, 0, s)).toBe(10);
    expect(needScore(3, 3, { ...s, h24: true, booking: true, chat: true, schema: true, faq: true })).toBe(0);
    expect(needScore(3, 0, { ...s, answering: true })).toBeLessThan(needScore(3, 0, s));
    const desk = offerOf(3, 0, s);
    expect(desk.main).toBe('frontdesk');
    expect(pitchOf('Sunbeam Rug Care', 'Tampa', 'carpet cleaning', ['A', 'B', 'C', 'D'], 0, 3, desk)).toMatch(/for a carpet cleaning company in Tampa\. It named A, B and C\. Sunbeam Rug Care didn't come up\. Quick question: who picks up/);
    expect(pitchOf('Pipe Pros', 'Orlando', 'plumber', ['A', 'B'], 0, 3, desk)).toMatch(/for a plumber in Orlando\. It named A and B\./);
    expect(pitchOf('Top Roof', 'Orlando', 'roofing company', ['A'], 1, 3, desk)).toMatch(/AI answers we checked for a roofing company in Orlando,/);
    expect(pitchOf('Fix Co', 'Orlando', 'auto repair shop', ['A'], 1, 3, desk)).toMatch(/checked for an auto repair shop in Orlando,/);
    expect(pitchOf('Hands', 'Orlando', 'handyman', ['A'], 1, 3, desk)).toMatch(/checked for a handyman in Orlando,/);
  });

  it('picks what to sell: the front desk first, a broken site as the backup, an answering service never with the front desk', () => {
    const s = { h24: false, booking: false, chat: false, answering: false, schema: false, faq: false };
    const broken = offerOf(3, 0, { ...s, mobile: false, https: false, year: 2019 });
    expect(broken.main).toBe('frontdesk');
    expect(broken.backup).toBe('website');
    const site = { main: 'website' as const, backup: 'frontdesk' as const, whyEn: "the site isn't built for phones", whyRu: '' };
    expect(pitchOf('Rug Co', 'Tampa', 'carpet cleaning', [], 0, 3, site)).toMatch(/on my phone, and the site isn't built for phones/);
    const answered = offerOf(3, 0, { ...s, answering: true, h24: true, booking: true, chat: true, mobile: true, https: true });
    expect(answered.main).toBe('visibility');
    expect(answered.backup).not.toBe('frontdesk');
    // read before (no site keys): unknown, not a gap
    expect(gapsOf({ ...s, h24: true, booking: true, chat: true, schema: true }).en).toEqual([]);
  });

  it('reads the site health from the page', () => {
    const ok = readHomepage('<meta name="viewport" content="width=device-width"><title>X</title><p>© 2025 X</p>', 'https://x.com/', 'https://x.com/', 900).signals;
    expect(ok).toMatchObject({ mobile: true, https: true, year: 2025, ms: 900 });
    const old = readHomepage('<title>Y</title><p>Copyright 2015-2019 Y</p>', 'http://y.com/', 'http://y.com/', 6000).signals;
    expect(old).toMatchObject({ mobile: false, https: false, year: 2019, ms: 6000, thin: true });
    expect(gapsOf(old).en.join(' ')).toMatch(/phones.*Not secure.*6 seconds.*© 2019/);
  });
});

describe('front office: the caller hears only what a visitor sees (16.12)', () => {
  const code = readHomepage('<title>Y</title><p>Copyright 2015 Y</p>', 'https://y.example/', 'https://y.example/', 900).signals;

  it('a phone page, this year’s © and a booking button drawn by a script end the claims the code made', () => {
    expect(gapsOf(code).en.join(' ')).toMatch(/phones.*© 2015/);
    const seen = signalsSeen(code, { url: 'https://y.example/', html: '<button>Book Online</button>', text: `${'Carpets cleaned in Tampa. '.repeat(40)}© 2026`, phoneWidth: 390 });
    expect(seen).toMatchObject({ mobile: true, year: 2026, booking: true, thin: false, ms: 900, seen: true });
    expect(gapsOf(seen).en.join(' ')).not.toMatch(/phones|©|booking/);
  });

  it('companies nobody looked at get a look in the background, once', async () => {
    app = createTestApp({ now: '2026-12-16T10:00:00', modules: ['agents', 'frontoffice'] });
    app.http.handler = () => new Response('<title>Y</title><p>Copyright 2015 Y</p>');
    const page = { error: null, asked: '', url: 'https://y.example/', status: 200, title: 'Y', about: '', text: '© 2026', html: '', width: 390, links: [], frames: [], brokenImages: [], phoneOff: false, jquery: null, bootstrap: null };
    let looks = 0;
    Object.assign(app.platform, { lookAtSite: async () => ((looks += 1), { computer: page, phone: page, inner: [] }) });
    app.ctx.db
      .prepare("INSERT INTO fo_prospects (niche, city, name, website, phone, signals, created_at, updated_at, need) VALUES ('carpet', 'Tampa', 'Y', 'https://y.example/', '(813) 555-0100', ?, '2026-11-12T10:00:00', '2026-11-12T10:00:00', 8)")
      .run(JSON.stringify(code));
    const svc = new FrontOfficeService(app.ctx, { resolve: async () => ['93.184.216.34'], pauseMs: 0 });
    expect(await svc.recheckSites()).toBe(1);
    expect(JSON.parse((app.ctx.db.prepare('SELECT signals FROM fo_prospects').get() as { signals: string }).signals)).toMatchObject({ mobile: true, year: 2026, seen: true });
    expect(await svc.recheckSites()).toBe(0);
    expect(looks).toBe(1);
  });
});

describe('front office: the round', () => {
  it('asks the assistant, finds companies, reads their sites, marks who AI left out, and builds the call sheet', async () => {
    app = createTestApp({ now: '2026-11-12T10:00:00', modules: ['agents', 'frontoffice'] });
    app.ctx.db.prepare("INSERT OR REPLACE INTO agent_engines (slot, name, base_url, model, enabled) VALUES (9, 'Mistral', 'https://api.mistral.ai/v1', 'm', 1)").run();
    app.ctx.secrets.set('agents.key.9' as never, 'k-test');
    const asked: string[] = [];
    app.http.handler = (url, init) => {
      if (url.includes('api.mistral.ai')) {
        asked.push(JSON.parse(String(init?.body)).inputs);
        return Response.json({ outputs: [{ type: 'tool.execution' }, { type: 'message.output', content: [{ type: 'text', text: ANSWER }, { type: 'tool_reference', title: 'HydraGlow', url: 'https://hydraglowtampa.com/' }] }] });
      }
      if (url.includes('duckduckgo.com') || url.includes('bing.com'))
        return new Response(
          `<div class="result"><a class="result__a" href="https://www.yelp.com/biz/a">Yelp</a></div>
           <div class="result"><a class="result__a" href="https://sunbeamrugs.com/tampa-carpet">Sunbeam</a></div>
           <div class="result"><a class="result__a" href="https://hydraglowtampa.com/">HydraGlow</a></div>
           <div class="result"><a class="result__a" href="https://nophone.com/">No phone</a></div>
           <div class="result"><a class="result__a" href="https://drugmaker.com/">Elsewhere</a></div>`,
        );
      if (url.startsWith('https://sunbeamrugs.com')) return new Response(PAGE, { headers: { 'content-type': 'text/html' } });
      if (url.startsWith('https://hydraglowtampa.com')) return new Response('<title>HydraGlow Carpet Cleaning Tampa Bay</title><a href="tel:8135550100">x</a> Open 24/7, book online', { headers: { 'content-type': 'text/html' } });
      if (url.startsWith('https://nophone.com')) return new Response('<title>No Phone Co</title>', { headers: { 'content-type': 'text/html' } });
      // a page the search engine gave by mistake: a phone, but not a word about the city
      if (url.startsWith('https://drugmaker.com')) return new Response('<title>Drug Maker Inc</title><a href="tel:8135550199">x</a>', { headers: { 'content-type': 'text/html' } });
      return new Response('nope', { status: 404 });
    };
    const svc = new FrontOfficeService(app.ctx, { resolve: async () => ['93.184.216.34'], pauseMs: 0 });
    const r = await svc.run('carpet', 'Tampa', 10);
    expect(r.asked).toBe(3);
    expect(asked[0]).toMatch(/carpets cleaned.*Tampa, Florida/);
    expect(r.added).toBe(2);
    const b = svc.board();
    const sun = b.prospects.find((p) => p.name === 'Sunbeam Rug Care')!;
    const hydra = b.prospects.find((p) => /HydraGlow/.test(p.name))!;
    expect(sun).toMatchObject({ aiAsked: 3, aiMentioned: 0, phone: '(813) 555-0142', status: 'new' });
    expect(sun.competitors[0]).toBe('Same Day Carpet Cleaning Service');
    expect(hydra.aiMentioned).toBe(3);
    expect(sun.need).toBeGreaterThan(hydra.need);
    expect(b.prospects[0]!.id).toBe(sun.id);
    expect(b.markets[0]).toMatchObject({ niche: 'carpet', city: 'Tampa' });
    // a second round adds nothing new from the same sites
    const again = await svc.run('carpet', 'Tampa', 10);
    expect(again.added).toBe(0);
    expect(again.skipped).toBeGreaterThan(0);

    const sheet = callSheet([sun]);
    expect(sheet).toMatch(/Sunbeam Rug Care — carpet cleaning, Tampa, FL/);
    expect(sheet).toMatch(/Phone: \(813\) 555-0142/);
    expect(sheet).toMatch(/AI recommends instead: Same Day Carpet Cleaning Service/);
    expect(sheet).toContain('Their demo: https://ai-frontdesk-demo.pages.dev/?biz=Sunbeam+Rug+Care&city=Tampa&niche=carpet');

    const client = app.client(frontofficeContract);
    expect((await client.setStatus({ id: sun.id, status: 'call', note: 'Mon 10am' })).status).toBe('call');
    expect((await client.board()).counts.call).toBe(1);
  });

  it('over the limit: the round stops at the first refusal and the background waits longer each time', async () => {
    expect([1, 2, 3, 4, 5, 6, 9].map((n) => nextAskIn(n) / 60_000)).toEqual([15, 30, 60, 120, 240, 360, 360]);
    app = createTestApp({ now: '2026-11-12T10:00:00', modules: ['agents', 'frontoffice'] });
    app.ctx.db.prepare("INSERT OR REPLACE INTO agent_engines (slot, name, base_url, model, enabled) VALUES (9, 'Mistral', 'https://api.mistral.ai/v1', 'm', 1)").run();
    app.ctx.secrets.set('agents.key.9' as never, 'k-test');
    let calls = 0;
    app.http.handler = (url) => {
      if (url.includes('api.mistral.ai')) calls += 1;
      return new Response('slow down', { status: 429 });
    };
    const svc = new FrontOfficeService(app.ctx, { pauseMs: 0 });
    await expect(svc.ask('carpet', 'Tampa')).rejects.toThrow(BUSY_TEXT);
    // one question with its short retries, not all three questions (3 × 4 calls every 4 minutes for a day)
    expect(calls).toBe(4);

    // the background: a market waiting for its answers, the limit refuses, the next try is 15 minutes away
    app.ctx.db
      .prepare("INSERT INTO fo_prospects (niche, city, name, website, phone, created_at, updated_at, need) VALUES ('carpet', 'Tampa', 'Co', 'https://co.com/', '(813) 555-0100', '2026-11-12T10:00:00', '2026-11-12T10:00:00', 5)")
      .run();
    const before = calls;
    const tick = frontofficeModule.tick!;
    const t0 = new Date('2026-11-12T10:00:00');
    // the module's own service pauses between retries in real seconds: the clock is run forward instead of waited for
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      tick(app.ctx, t0);
      for (let i = 0; i < 40 && askBackoff().fails === 0; i += 1) await vi.advanceTimersByTimeAsync(5_000);
      expect(askBackoff().fails).toBe(1);
      expect(askBackoff().until).toBe(t0.getTime() + 15 * 60_000);
      const afterFirst = calls;
      expect(afterFirst).toBeGreaterThan(before);
      // 5 and 10 minutes later the assistant is left alone (before, every 4 minutes asked again)
      tick(app.ctx, new Date(t0.getTime() + 5 * 60_000));
      await vi.advanceTimersByTimeAsync(60_000);
      tick(app.ctx, new Date(t0.getTime() + 10 * 60_000));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(afterFirst);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks Groq’s model with its browser first; a refused key passes the question on, a spent day is said without the account id', async () => {
    app = createTestApp({ now: '2026-12-21T10:00:00', modules: ['agents', 'frontoffice'] });
    const db = app.ctx.db;
    db.prepare("INSERT OR REPLACE INTO agent_engines (slot, name, base_url, model, enabled) VALUES (2, 'Groq', 'https://api.groq.com/openai/v1', 'openai/gpt-oss-120b', 1)").run();
    db.prepare("INSERT OR REPLACE INTO agent_engines (slot, name, base_url, model, enabled) VALUES (9, 'Mistral', 'https://api.mistral.ai/v1', 'm', 1)").run();
    app.ctx.secrets.set('agents.key.2' as never, 'g-test');
    app.ctx.secrets.set('agents.key.9' as never, 'k-test');
    const hosts: string[] = [];
    let slow = 1;
    app.http.handler = (url, init) => {
      hosts.push(new URL(url).hostname);
      if (!url.includes('api.groq.com')) return new Response('{"message":"You need a subscription to access this API."}', { status: 402 });
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'openai/gpt-oss-20b', tools: [{ type: 'browser_search' }] });
      // the minute's limit first: the same question is asked again when Groq says it may be
      if (slow-- > 0) return new Response(JSON.stringify({ error: { message: 'Rate limit reached … on tokens per minute (TPM): Limit 8000, Used 6994' } }), { status: 429, headers: { 'retry-after': '39' } });
      return Response.json({ choices: [{ message: { content: `${ANSWER}【2†L6-L10】`, executed_tools: [{ name: 'browser.search', output: 'L1: URL: https://exa.ai/search?q=x' }, { name: 'browser.open', output: 'L0: \nL1: URL:\nL2: https://hydraglowtampa.com/\nL3: HydraGlow' }] } }] });
    };
    const svc = new FrontOfficeService(app.ctx, { pauseMs: 0 });
    const r = await svc.ask('carpet', 'Tampa');
    expect(r.asked).toBe(3);
    expect(r.recommended).toContain('Same Day Carpet Cleaning Service');
    expect(hosts).toEqual(Array(4).fill('api.groq.com'));
    const kept = db.prepare('SELECT DISTINCT engine, answer, sources FROM fo_answers').all() as { engine: string; answer: string; sources: string }[];
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ engine: 'groq-browser/openai/gpt-oss-20b', answer: ANSWER, sources: '[{"title":"hydraglowtampa.com","url":"https://hydraglowtampa.com/"}]' });

    app.http.handler = (url) => (url.includes('groq') ? new Response('denied', { status: 403 }) : Response.json({ outputs: [{ type: 'message.output', content: ANSWER }] }));
    expect((await svc.ask('carpet', 'Tampa')).asked).toBe(3);

    // the day's limit: one call, no waiting for minutes, and the words shown name the limit, not the account
    db.prepare('DELETE FROM agent_engines WHERE slot = 9').run();
    let calls = 0;
    app.http.handler = () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { message: 'Rate limit reached for model `openai/gpt-oss-20b` in organization `org_01abc` service tier `on_demand` on tokens per day (TPD): Limit 200000, Used 199000, Requested 6110.' } }), { status: 429, headers: { 'retry-after': '1400' } });
    };
    await expect(svc.ask('carpet', 'Tampa')).rejects.toThrow(`${BUSY_TEXT} (groq-browser/openai/gpt-oss-20b: tokens per day, limit 200000)`);
    expect(calls).toBe(1);
  });

  it('says plainly when there is no assistant key', async () => {
    app = createTestApp({ now: '2026-11-12T10:00:00', modules: ['agents', 'frontoffice'] });
    app.ctx.db.prepare("DELETE FROM agent_engines WHERE base_url LIKE '%mistral%'").run();
    const svc = new FrontOfficeService(app.ctx, { pauseMs: 0 });
    await expect(svc.ask('carpet', 'Tampa')).rejects.toThrow(/Mistral/);
  });
});

describe('front office: the caller, the leads list and the coach', () => {
  const seed = (app: TestApp, website: string, phone: string, name: string) =>
    app.ctx.db
      .prepare("INSERT INTO fo_prospects (niche, city, name, website, phone, created_at, updated_at, need) VALUES ('carpet', 'Tampa', ?, ?, ?, '2026-11-12T10:00:00', '2026-11-12T10:00:00', 8)")
      .run(name, website, phone).lastInsertRowid as number;

  it('a refusal at the caller closes the same company in the leads list and stops the letters; a lead closed there closes it here', async () => {
    app = createTestApp({ now: '2026-11-12T10:00:00', modules: ['leads', 'agents', 'frontoffice'] });
    const leads = app.client(leadsContract);
    const a = await leads.create({ name: 'Sunbeam Rug Care', channel: 'email', url: 'https://www.sunbeamrugs.com/', contact: 'info@sunbeamrugs.com', city: 'Tampa, FL', niche: 'carpet' });
    const b = await leads.create({ name: 'Harbor Steam', channel: 'email', url: 'https://harborsteam.com/', contact: 'hi@harborsteam.com', city: 'Tampa, FL', niche: 'carpet' });
    const pa = seed(app, 'https://sunbeamrugs.com/', '(813) 555-0142', 'Sunbeam Rug Care');
    const pb = seed(app, 'https://harborsteam.com/', '(813) 555-0199', 'Harbor Steam');
    const svc = new FrontOfficeService(app.ctx, { pauseMs: 0 });
    const client = app.client(frontofficeContract);

    const marked = await client.setStatus({ id: pa, status: 'no', note: 'has a receptionist', by: 'caller' });
    expect(marked).toMatchObject({ status: 'no', statusBy: 'caller', leadId: a.id });
    const la = app.ctx.db.prepare('SELECT status, do_not_contact, notes FROM leads WHERE id = ?').get(a.id) as { status: string; do_not_contact: number; notes: string };
    expect(la.status).toBe('lost');
    expect(la.do_not_contact).toBe(1);
    expect(la.notes).toMatch(/фронт-офис .* звонящий: отказ/);

    await leads.update({ id: b.id, patch: { status: 'won' } });
    const board = svc.board();
    expect(board.prospects.find((p) => p.id === pb)).toMatchObject({ status: 'won', statusBy: 'leads', leadId: b.id });
  });

  it('the coach writes briefs in English that wait for a look, and is trusted only after ten passed in a row', () => {
    app = createTestApp({ now: '2026-11-12T10:00:00', modules: ['agents', 'frontoffice'] });
    const svc = new FrontOfficeService(app.ctx, { pauseMs: 0 });
    const ids = Array.from({ length: 12 }, (_, i) => seed(app, `https://c${i}.com/`, `(813) 555-01${String(i).padStart(2, '0')}`, `Co ${i}`));
    expect(() => svc.setBrief(ids[0]!, 'Ковры, Тампа — без ночных звонков', 'fo-coach')).toThrow(/по-английски/);
    for (const id of ids.slice(0, 10)) {
      expect(svc.setBrief(id, 'Family carpet cleaner in Tampa. AI names Zerosoil and Halvern\'s Best instead. Ask: who picks up at 9 pm?', 'fo-coach').briefState).toBe('draft');
    }
    ids.slice(0, 9).forEach((id) => svc.judgeBrief(id, true));
    expect(svc.coachTrust()).toMatchObject({ ok: 9, trusted: false });
    svc.judgeBrief(ids[9]!, false, 'invented a review count');
    expect(svc.coachTrust()).toMatchObject({ bad: 1, trusted: false });
    expect(svc.get(ids[9]!).note).toMatch(/шпаргалка отклонена: invented a review count/);
    expect(svc.setBrief(ids[10]!, 'Pool service in Tampa, no online booking. Ask: how do people book you on weekends?', 'fo-coach').briefState).toBe('draft');
    expect(svc.flag(ids[11]!, 'national franchise').flag).toBe('national franchise');
    expect(svc.unflag(ids[11]!).flag).toBe('');
  });
});

describe('not a local company (2026-11-14)', () => {
  it('tells where a number is from', async () => {
    const { phoneRegion } = await import('./logic');
    expect(phoneRegion('(954) 555-0147', 'Fort Lauderdale')).toBe('city');
    expect(phoneRegion('(407) 555-0105', 'Fort Lauderdale')).toBe('florida');
    expect(phoneRegion('(212) 555-0180', 'Fort Lauderdale')).toBe('far');
    expect(phoneRegion('(866) 555-0196', 'Fort Lauderdale')).toBe('tollfree');
    expect(phoneRegion('+1 813 555 0142', 'Tampa')).toBe('city');
  });
  it('flags directories and lead sellers, keeps real firms', async () => {
    const { notLocalReason, genericName } = await import('./logic');
    expect(notLocalReason('Pool Service Scout', '(212) 555-0180', 'Fort Lauderdale')).toMatch(/не из Флориды/);
    expect(notLocalReason('Pool Cleaning in Fort Lauderdale', '(407) 555-0105', 'Fort Lauderdale')).toMatch(/посредник/);
    expect(notLocalReason('Paxton Pool & Spa', '(866) 555-0196', 'Fort Lauderdale')).toBe('');
    expect(notLocalReason('Tampa Pest Control', '(813) 555-0142', 'Tampa')).toBe('');
    expect(notLocalReason('Blue Water Pools', '(407) 555-0105', 'Fort Lauderdale')).toBe('');
    expect(genericName('Hobb\'s Carpet Cleaning', 'Tampa')).toBe(false);
  });
  it('takes the brand out of a title used as the site name', async () => {
    const { brandPart } = await import('./logic');
    expect(brandPart('Pool Service Company | Paxton Pool & Spa')).toBe('Paxton Pool & Spa');
    expect(brandPart('Cold Life AC')).toBe('Cold Life AC');
    expect(brandPart('Orlando Plumber: Top Rated 24/7 Orlando Plumbing by Ellery Plumbing')).toBe('Ellery Plumbing');
    expect(brandPart('Elstow Orlando - MMG Electric')).toBe('MMG Electric');
    expect(brandPart('Commercial Roofing Company Jacksonville, FL - JPRKC Weather Defense')).toBe('JPRKC Weather Defense');
    expect(brandPart('AC Repair Orlando | AC Installation Orlando | Barrow Hartwell AC')).toBe('Barrow Hartwell AC');
    expect(brandPart('AC Repair Miami | Same-Day HVAC Service in Miami – AC Cousins')).toBe('AC Cousins');
    expect(brandPart('Plumbing Services in Central Florida | Fenwick Quality Plumbing')).toBe('Fenwick Quality Plumbing');
    expect(brandPart("Glenmoor Door Repair Tampa Bay, FL | Pellam's Garage Doors")).toBe("Pellam's Garage Doors");
    expect(brandPart('Roofing Contractor Jacksonville FL | Selby Roofing LLC')).toBe('Selby Roofing LLC');
  });
});

describe('the page for the caller (2026-11-14)', () => {
  it('is plain HTML with tap-to-call numbers, the offer and the opening line, and nothing unescaped', async () => {
    const { callerPage } = await import('./desk-page');
    const html = callerPage(
      [
        { id: 7, name: 'Pellam\'s <Garage> Doors', niche: 'garage', city: 'St. Petersburg', phone: '(727) 555-0142', website: 'https://pellams.example/', aiAsked: 3, aiMentioned: 0, competitors: ['A', 'B'], pitch: 'I asked an AI assistant & it named others.', offer: { main: 'visibility', backup: 'frontdesk', whyEn: 'AI assistants recommend competitors', whyRu: '' }, need: 8 },
      ],
      new Date('2026-11-14T08:00:00Z'),
    );
    expect(html).toContain('href="tel:+17275550142"');
    expect(html).toContain('Pellam\'s &lt;Garage&gt; Doors');
    expect(html).not.toContain('<Garage>');
    expect(html).toContain('Offer: AI Visibility');
    expect(html).toContain('named in 0 of 3 answers');
    expect(html).toContain('noindex');
    expect(html).toContain('Never record a call');
    expect(html).toContain('sms:+17275550142');
  });
});

describe('names in answers of other shapes', () => {
  it('takes the company column of a table, not the headings, the reasons or the steps around it', () => {
    const answer = `Here are companies that offer **24/7 emergency service**:

| Rank | Company Name | Why |
|------|--------------|-----|
| 1 | **Emergency Demo Bugs FL** | 1. **Top-rated** by many <br>2. **Local focus** |
| 2 | **Bug Demo, LLC** (call now) | same day |

### How to get started
1. **Choose the company** that fits.`;
    expect(namesIn(answer)).toEqual(['Emergency Demo Bugs FL', 'Bug Demo, LLC (call now)']);
  });

  it('leaves headings about many companies out, and a table about one company', () => {
    expect(namesIn('**Top-rated pool service companies in Fort Lauderdale, Florida**\n\n- Third Pools Demo  \n- Topaz Demo Pool')).toEqual(['Third Pools Demo', 'Topaz Demo Pool']);
    expect(namesIn('**Recommended Provider in Tampa, FL**\n\n| Feature | Details |\n|---|---|\n| Location | Tampa |')).toEqual([]);
  });
});

describe('the limit the assistant names', () => {
  it('reads the limit out of a 429, keeps other bodies short and the account id out', () => {
    expect(quotaOf('Too Many Requests')).toBe('Too Many Requests');
    expect(quotaOf('{"error":{"message":"Model is over capacity for org_01abc"}}')).toBe('Model is over capacity for …');
  });
});
