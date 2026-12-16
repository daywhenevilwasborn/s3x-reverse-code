import { afterEach, describe, expect, it } from 'vitest';
import type { PageSight, SiteLook, SiteSight } from '@main/core/context';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { fixOffers } from '@modules/agents/api';
import { claimsOf, judge, quotesIn, unreadFacts } from './presend';
import { LeadsService } from './service';
import { servesPhones, type SiteProblem, type SiteReport } from './site-check';
import { type Eyes, needsEyes, PROOF_VERSION, proveReport, throughEyes } from './visitor-eyes';

const LONG = 'We have been making things by hand in this town for a long time and we love to show people around. '.repeat(5);
const page = (over: Partial<PageSight> = {}): PageSight => ({ error: null, asked: 'https://x.example/', url: 'https://x.example/', status: 200, title: 'X', about: '', text: LONG, html: '<body></body>', width: 1366, links: [], frames: [], brokenImages: [], phoneOff: false, jquery: null, bootstrap: null, ...over });
const sight = (computer: Partial<PageSight> = {}, phone: Partial<PageSight> = {}, inner: PageSight[] = []): SiteSight => ({ computer: page(computer), phone: page({ width: 390, ...phone }), inner });
const report = (over: Partial<SiteReport>): SiteReport => ({ url: 'https://x.example', problems: [], builder: null, year: null, finding: 'x', ...over });
const problemsOf = (r: SiteReport, s: SiteSight): SiteProblem[] => throughEyes(r, s, null, undefined, 2026).problems;

describe('a fault counts only when a visitor can see it (16.12)', () => {
  it('template text in a closed side tray is no finding (Red Kiln, Quillmark)', () => {
    const r = report({ problems: ['placeholder', 'slow'], speed: { score: 20, lcp: 9 }, seen: { placeholder: '"Lorem ipsum dolor sit amet"' } });
    const out = throughEyes(r, sight());
    expect(out.problems).toEqual(['slow']);
    expect(out.seen?.placeholder).toBeUndefined();
    expect(out.finding).not.toMatch(/template text/);
    expect(out.evidence).toMatch(/на экране не подтвердилось: placeholder/);
  });

  it('keeps what is on the screen, whatever its case and lines, on either screen', () => {
    const out = throughEyes(report({ problems: ['placeholder'] }), sight({}, { text: `${LONG}\nYOUR CUSTOM\n TEXT HERE` }));
    expect(out.problems).toEqual(['placeholder']);
    expect(out.seen?.placeholder).toBe('"YOUR CUSTOM TEXT HERE"');
  });

  it('a dead link counts when a visitor can reach it and the page it opens says «not found»', () => {
    const r = report({ problems: ['broken_links'], broken: { images: [], links: [{ label: 'Locations', url: 'https://x.example/locations' }, { label: 'Book Trial', url: 'https://x.example/booking' }] } });
    const links = [{ label: 'Book Trial', url: 'https://www.x.example/booking/' }];
    const gone = page({ asked: 'https://x.example/booking', url: 'https://x.example/booking', status: 404, title: 'Page not found', text: 'Oops!' });
    expect(throughEyes(r, sight({ links }, {}, [gone])).seen?.broken_links).toBe('«Book Trial» → /booking');
    // the server says 404 and the page is there all the same
    expect(problemsOf(r, sight({ links }, {}, [{ ...gone, title: 'Book a trial', text: LONG }]))).toEqual([]);
    // the link works in a browser
    expect(problemsOf(r, sight({ links }, {}, [{ ...gone, status: 200 }]))).toEqual([]);
    // nobody can click it
    expect(problemsOf(r, sight({}, {}, [gone]))).toEqual([]);
  });

  it('an image that did load in the browser is not broken', () => {
    const r = report({ problems: ['broken_media'], broken: { images: ['image-1.png'], links: [] } });
    expect(problemsOf(r, sight({ brokenImages: ['image-1.png'] }))).toEqual(['broken_media']);
    expect(problemsOf(r, sight())).toEqual([]);
  });

  it('«no phone version» is the width the phone lays the page out in, not a missing tag', () => {
    expect(problemsOf(report({ problems: ['no_mobile', 'legacy'] }), sight({}, { width: 980 }))).toEqual(['no_mobile', 'legacy']);
    expect(problemsOf(report({ problems: ['no_mobile', 'legacy'] }), sight())).toEqual([]);
  });

  it('phones make a number a link by themselves: only a page that forbids it has the fault', () => {
    expect(problemsOf(report({ problems: ['no_tel'] }), sight())).toEqual([]);
    expect(problemsOf(report({ problems: ['no_tel'] }), sight({}, { phoneOff: true }))).toEqual(['no_tel']);
  });

  it('the © year is the one on the screen: a script may write this year', () => {
    const r = report({ problems: ['dated'], year: 2015 });
    expect(problemsOf(r, sight({ text: `${LONG} © 2026` }))).toEqual([]);
    expect(problemsOf(r, sight())).toEqual([]);
    expect(throughEyes(r, sight({ text: `${LONG} Copyright © 2012-2015 X` }), null, undefined, 2026)).toMatchObject({ problems: ['dated'], year: 2015 });
  });

  it('booking drawn by a script, on the home page or an inner one, ends «no booking»', () => {
    const r = report({ problems: ['no_booking'] });
    expect(problemsOf(r, sight())).toEqual(['no_booking']);
    expect(problemsOf(r, sight({ links: [{ label: 'Book Now', url: '' }] }))).toEqual([]);
    expect(problemsOf(r, sight({}, {}, [page({ html: '<iframe src="https://calendly.com/x"></iframe>' })]))).toEqual([]);
    expect(problemsOf(r, sight({ text: `${LONG} Parents can register online for spring.` }))).toEqual([]);
    expect(problemsOf(r, sight({ links: [{ label: 'Enroll Now', url: 'https://x.example/fall' }] }))).toEqual([]);
    // a tattoo parlor's request form, a bakery's tiles with prices, a studio's client login (16.12, seen in the queue)
    expect(problemsOf(r, sight({ links: [{ label: 'Tattoo Request', url: '' }] }))).toEqual([]);
    expect(problemsOf(r, sight({ links: ['DAKOTA $ 8.50', '$ 2.95', '$ 7.50'].map((label) => ({ label, url: '' })) }))).toEqual([]);
    expect(problemsOf(r, sight({ links: [{ label: 'Client Login', url: '' }] }))).toEqual([]);
    expect(problemsOf(r, sight({ links: [{ label: 'Contact', url: '' }, { label: '(212) 555-0142', url: '' }] }))).toEqual(['no_booking']);
    expect(problemsOf(r, sight({ links: [{ label: 'Sign up for our newsletter', url: '' }] }))).toEqual(['no_booking']);
    // a page that shows almost nothing proves nothing
    expect(problemsOf(r, sight({ text: 'Enter' }))).toEqual([]);
  });

  it('old software is what runs on the page, not a file name; WordPress’s patched jQuery is left out', () => {
    const signals = { outdated: ['jQuery 1.12.4'] } as SiteReport['signals'];
    const r = report({ problems: ['outdated_cms'], signals });
    expect(throughEyes(r, sight({ jquery: '1.12.4' })).seen?.outdated_cms).toBe('jQuery 1.12.4');
    expect(problemsOf(r, sight({ jquery: '3.7.1' }))).toEqual([]);
    expect(problemsOf(r, sight({ jquery: '1.12.4-wp' }))).toEqual([]);
    expect(problemsOf(r, sight())).toEqual([]);
  });

  it('a typed arrow is not code', () => {
    const r = report({ problems: ['raw_code'] });
    expect(problemsOf(r, sight({ text: `${LONG}\nLearn more -->\n` }))).toEqual([]);
    expect(problemsOf(r, sight({ text: `<!-- header -->\n${LONG}` }))).toEqual(['raw_code']);
  });

  it('a wall in front of the page proves nothing; a reason to keep silent needs no proof', () => {
    expect(problemsOf(report({ problems: ['no_booking'] }), sight({ title: 'Just a moment...', text: 'Verify you are human' }))).toEqual(['blocked']);
    expect(problemsOf(report({ problems: ['no_booking'] }), sight({ status: 403 }))).toEqual(['blocked']);
    expect(problemsOf(report({ problems: ['chain'] }), sight())).toEqual(['chain']);
    expect(problemsOf(report({ problems: ['slow'] }), sight({ text: `${LONG} We are permanently closed.` }))).toContain('closed');
  });

  it('asks the browser about everything a letter may claim', () => {
    expect(needsEyes(report({ problems: ['slow', 'chain'] }))).toBe(false);
    expect(needsEyes(report({ problems: ['slow', 'no_https'] }))).toBe(true);
  });
});

describe('the door: does the address open, and how', () => {
  const eyes = (opens: Record<string, string | null | { url: string }>, seen: SiteSight = sight()): Eyes & { looked: string[] } => {
    const looked: string[] = [];
    return {
      looked,
      opensPage: async (url) => {
        const r = opens[url] === undefined ? 'ERR_CONNECTION_TIMED_OUT' : opens[url]!;
        return r === null ? { error: null, url } : typeof r === 'string' ? { error: r, url } : { error: null, url: r.url };
      },
      lookAtSite: async (url: string, look?: SiteLook) => {
        looked.push(url);
        look?.inner?.(seen.computer);
        return seen;
      },
    };
  };
  const all = (e: string) => ({ 'https://x.example/': e, 'https://www.x.example/': e, 'http://x.example/': e, 'http://www.x.example/': e });

  it('a certificate our reader dislikes and the browser accepts is no warning', async () => {
    const e = eyes({ 'https://x.example/': null });
    expect((await proveReport(report({ problems: ['cert', 'slow'], certKind: 'other' }), e)).problems).toEqual(['slow']);
    expect(e.looked).toEqual(['https://x.example/']);
  });

  it('names the browser’s own reason; a plain address that works is «Not secure», not a warning page', async () => {
    const out = await proveReport(report({ problems: ['cert', 'no_booking'], certKind: 'other' }), eyes(all('ERR_CERT_DATE_INVALID')));
    expect(out).toMatchObject({ problems: ['cert'], certKind: 'expired' });
    expect(out.finding).toMatch(/has expired/);
    const plain = await proveReport(report({ problems: ['cert'] }), eyes({ ...all('ERR_CERT_COMMON_NAME_INVALID'), 'http://x.example/': null }));
    expect(plain.problems).toEqual(['no_https']);
  });

  it('«does not load» only when it is true for everyone, not for us abroad', async () => {
    const online = { 'https://example.com/': null };
    expect((await proveReport(report({ problems: ['unreachable'] }), eyes({ ...all('ERR_NAME_NOT_RESOLVED'), ...online }))).problems).toEqual(['unreachable']);
    expect((await proveReport(report({ problems: ['unreachable'] }), eyes({ ...all('ERR_CONNECTION_TIMED_OUT'), ...online }))).problems).toEqual(['blocked']);
    await expect(proveReport(report({ problems: ['unreachable'] }), eyes(all('ERR_NAME_NOT_RESOLVED')))).rejects.toThrow(/нет интернета/);
    // our reader could not open it, the browser can: nothing was read, nothing is claimed
    expect((await proveReport(report({ problems: ['unreachable'] }), eyes({ 'https://x.example/': null }))).problems).toEqual(['blocked']);
  });
});

describe('is there a phone version: asked as a phone', () => {
  it('a page with a viewport for phones counts, an error or a page without one does not', async () => {
    expect(await servesPhones('https://x.example', async () => ({ status: 200, html: '<meta name="viewport" content="width=device-width">' }))).toBe(true);
    expect(await servesPhones('https://x.example', async () => ({ status: 200, html: '<table bgcolor="red">' }))).toBe(false);
    // a cache that keeps the computer's page for everybody is asked past
    expect(await servesPhones('https://x.example/', async (u) => ({ status: 200, html: u.includes('?v=') ? '<meta name=viewport content="width=device-width">' : '<table>' }))).toBe(true);
    expect(await servesPhones('https://x.example', async () => Promise.reject(new Error('timeout')))).toBe(false);
  });
});

describe('the lock: a letter says only what was confirmed', () => {
  const letter = (first: string, more = ''): string => `Hi,\n\n${first}\n\nI'm Lulu. I can fix it for $49, usually in 1–2 days.${more ? `\n\n${more}` : ''}\n\nShall I?\n\nLulu, madetobetouched`;

  it('reads the writers’ words about phones and a quoted template text', () => {
    expect(claimsOf("On a phone, x.com doesn't fit the small screen because the page isn't set up for mobile.")).toEqual(['no_mobile']);
    expect(claimsOf('The homepage of x.com shows "Your Custom Text Here" and "This block is invalid".')).toEqual(['placeholder']);
  });

  it('every «I also noticed» phrase the system gives a writer is read as exactly its own fact', () => {
    const problems = ['cert', 'no_https', 'raw_code', 'placeholder', 'broken_media', 'broken_links', 'no_booking', 'slow', 'no_mobile', 'dated', 'no_tel', 'outdated_cms'];
    for (const region of ['us', 'pl'] as const)
      for (const niche of ['Bakery', 'Hair salon'])
        for (const o of fixOffers(problems, region, niche)) {
          expect(claimsOf(o.also), `${region} ${o.also}`).toContain(o.problem);
          if (region === 'us') expect(unreadFacts(letter('The homepage of x.com shows "Lorem ipsum".', `I also noticed ${o.also}; happy to fix that too.`)), o.also).toEqual([]);
        }
  });

  it('holds a main fact nobody can check, even next to a confirmed one', () => {
    const body = letter('The gallery of x.com looks unfinished to visitors.', 'I also noticed an old copyright year at the bottom; happy to fix that too.');
    expect(unreadFacts(body)).toEqual(['The gallery of x.com looks unfinished to visitors.']);
    expect(judge(body, report({ problems: ['dated'] }))).toMatchObject({ ok: false, reason: expect.stringMatching(/проверить нечем/) });
    expect(unreadFacts(letter('x.com has an old copyright year.', 'I also noticed slow loading on phones and a menu that is out of date; happy to fix those too.'))).toEqual(['a menu that is out of date']);
  });

  it('holds a quote that is not on the screen, and a word about their ads', () => {
    const seen = report({ problems: ['placeholder'], screen: 'welcome lorem ipsum dolor' });
    expect(judge(letter('The homepage of x.com still says "Lorem ipsum".'), seen).ok).toBe(true);
    expect(judge(letter('The homepage of x.com still says "Your Custom Text Here".'), seen).reason).toMatch(/на экране такого текста нет/);
    expect(judge(letter('The homepage of x.com still says "Lorem ipsum". Someone who taps your Google ad lands on it.'), seen).reason).toMatch(/рекламу/);
    // the subject line is held to the same proof
    expect(judge(letter('The homepage of x.com still says "Lorem ipsum".'), seen, undefined, 'x.com shows "Not secure"').reason).toMatch(/нет HTTPS/);
    expect(judge(letter('The homepage of x.com still says "Lorem ipsum".'), seen, undefined, 'the homepage of x.com').ok).toBe(true);
    expect(quotesIn('The browser shows a "Not secure" warning. Just reply "yes".')).toEqual([]);
  });
});

describe('recheckBeforeSend through the browser', () => {
  let app: TestApp;
  afterEach(() => app?.close());
  const open = (): void => {
    app = createTestApp({ now: '2026-12-16T10:00:00', modules: ['leads', 'templates'] });
  };
  const lookWith = (look: () => Promise<SiteSight>): void => {
    Object.assign(app.platform, { lookAtSite: look, opensPage: async (url: string) => ({ error: null, url }) });
  };

  it('holds a letter about hidden text, and one whose page the browser could not open', async () => {
    open();
    const svc = new LeadsService(app.ctx, undefined, async (url) => report({ url, problems: ['placeholder'], seen: { placeholder: '"Lorem ipsum"' } }));
    const lead = svc.create({ name: 'Red Kiln', channel: 'email', url: 'https://bon.example', contact: 'a@bon.example' });
    const letter = 'Hi, the homepage still says "Lorem ipsum".\n\nLulu, madetobetouched';
    const named = { title: 'Red Kiln', html: '<title>Red Kiln</title>' };
    lookWith(async () => sight(named));
    expect((await svc.site.recheckBeforeSend(lead.id, letter)).reason).toMatch(/сейчас этого нет/);
    lookWith(async () => sight({ ...named, text: 'Lorem ipsum dolor' }));
    expect((await svc.site.recheckBeforeSend(lead.id, letter)).ok).toBe(true);
    lookWith(async () => Promise.reject(new Error('страница не загрузилась')));
    expect((await svc.site.recheckBeforeSend(lead.id, letter)).reason).toMatch(/не удалось перепроверить/);
  });

  it('a queued lead proved by the code alone is looked at again, and leaves the queue when nothing is left', async () => {
    open();
    let problems: SiteProblem[] = ['placeholder'];
    const svc = new LeadsService(app.ctx, undefined, async (url) => report({ url, problems }));
    const lead = svc.create({ name: 'Quillmark', channel: 'email', url: 'https://ink.example', contact: 'a@ink.example' });
    await svc.site.analyzeBatch();
    expect(svc.get(lead.id)).toMatchObject({ status: 'queued', screenState: 'strong' });
    lookWith(async () => sight());
    expect((await svc.site.analyzeBatch()).checked).toBe(1);
    expect(svc.get(lead.id)).toMatchObject({ status: 'new', screenState: 'weak' });
    problems = [];
    expect((await svc.site.analyzeBatch()).checked).toBe(0);
    expect(PROOF_VERSION).toBeGreaterThan(0);
  });

  it('«no website» is a fact too: it waits until somebody searched for one', async () => {
    open();
    const svc = new LeadsService(app.ctx);
    const lead = svc.create({ name: 'Lumen Salon', channel: 'email', url: '', contact: 'a@lumen.example' });
    const letter = "Hi, I couldn't find a website for Lumen Salon.\n\nLulu, madetobetouched";
    expect((await svc.site.recheckBeforeSend(lead.id, letter)).reason).toMatch(/ещё не искали/);
    app.ctx.db.prepare("UPDATE leads SET screen_detail = '{\"searched\":true}' WHERE id = ?").run(lead.id);
    expect((await svc.site.recheckBeforeSend(lead.id, letter)).ok).toBe(true);
  });
});
