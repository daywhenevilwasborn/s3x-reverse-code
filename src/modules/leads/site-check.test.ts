import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { LeadsService } from './service';
import { analyzeHtml, bookingEvidence, closedText, findingFor, hasBookingLink, nextUrl, secondLookPages, siteCountry, type SiteReport } from './site-check';

describe('a business that says it is closed', () => {
  it('is heard in its own words, and an open one is not taken for it', () => {
    // a dance school's front page: the letter about its phone layout was approved and waiting
    expect(closedText('Denver, Colorado\nMaple Hall has closed\nWe are no longer teaching classes. Please reach out to our sister schools:')).toBe(true);
    for (const t of ['We are no longer teaching classes.', 'After 30 years the shop has closed.', 'We have officially closed for good!', 'The studio is no longer in business', 'Rosa has closed her books. The store is permanently closed'])
      expect(closedText(t), t).toBe(true);
    for (const t of [
      'Registration for the fall session has closed.',
      'The contest has closed.',
      'We are closed on Mondays.',
      'The gym has closed its pool for repairs.',
      'We are no longer offering classes on Sunday, see the new schedule.',
      'Do not let a slow season drive you out of business',
    ])
      expect(closedText(t), t).toBe(false);
  });
});

describe('analyzeHtml', () => {
  const page = (head: string, body: string) => `<html><head>${head}${'<!-- pad -->'.repeat(60)}</head><body>${body}</body></html>`;

  it('reads a phone-ready, current site with booking as clean', () => {
    const r = analyzeHtml(page('<meta name="viewport" content="width=device-width">', '<a href="/book">Book now</a> © 2026 Shop'), 2026);
    expect(r.problems).toEqual([]);
  });

  it('flags a phone number that cannot be tapped (2026-11-13)', () => {
    const vp = '<meta name="viewport" content="width=device-width">';
    expect(analyzeHtml(page(vp, '<a href="/book">Book</a> Call (813) 555-0142 © 2026'), 2026).problems).toContain('no_tel');
    expect(analyzeHtml(page(vp, '<a href="/book">Book</a> <a href="tel:+18135550142">(813) 555-0142</a> © 2026'), 2026).problems).not.toContain('no_tel');
    expect(analyzeHtml(page(vp, '<a href="/book">Book</a> Call 813-555-0142 © 2026'), 2026).problems).toContain('no_tel');
  });

  it('flags missing viewport, old copyright year and the builder', () => {
    const r = analyzeHtml(page('<script src="https://static.wixstatic.com/x.js"></script>', 'Call us. © 2016 Old Shop. Book a table'), 2026);
    expect(r.problems).toContain('dated');
    expect(r.problems).not.toContain('no_mobile');
    expect(r.builder).toBe('Wix');
    expect(r.year).toBe(2016);
    const plain = analyzeHtml(page('', 'Call us. © 2012 Old Shop. Book a table'), 2026);
    expect(plain.problems).toEqual(expect.arrayContaining(['no_mobile', 'dated']));
    expect(analyzeHtml(page('', '© 2020 Modern enough. Book now'), 2026).problems).not.toContain('dated');
  });

  it('reads hosting placeholders as dead pages and 90s layouts as legacy', () => {
    expect(analyzeHtml(page('<meta name="viewport" content="x">', 'Website Expired. This account has expired'), 2026).problems).toContain('parked');
    expect(analyzeHtml(page('<meta name="viewport" content="x">', '<script>var u="/lander"</script>'), 2026).problems).toContain('parked');
    // a big real site that merely mentions such words is not a placeholder
    expect(analyzeHtml(page('<meta name="viewport" content="x">', 'site not found? '.repeat(6000)), 2026).problems).not.toContain('parked');
    expect(analyzeHtml(page('', '<center><font size=2>Welcome</font></center> © 2019 Book now'), 2026).problems).toEqual(expect.arrayContaining(['legacy', 'no_mobile']));
    expect(analyzeHtml(page('<meta name="viewport" content="x">', '<center>Welcome</center> Book now'), 2026).problems).not.toContain('legacy');
  });

  it('flags Flash and parked pages', () => {
    expect(analyzeHtml(page('<meta name="viewport" content="x">', '<embed src="intro.swf">'), 2026).problems).toContain('flash');
    expect(analyzeHtml(page('<meta name="viewport" content="x">', 'This domain is for sale'), 2026).problems).toContain('parked');
  });

  it('only says there is no booking when the page is big enough to judge', () => {
    expect(analyzeHtml('<meta name="viewport" content="x"> hi', 2026).problems).not.toContain('no_booking');
    expect(analyzeHtml(page('<meta name="viewport" content="x">', 'Our story. '.repeat(100)), 2026).problems).toContain('no_booking');
  });
});

describe('findingFor', () => {
  it('leads with the strongest problem and continues "I came across X and …"', () => {
    expect(findingFor(['cert', 'no_mobile'], null, null)).toMatch(/^noticed that your website shows a browser security warning/);
    expect(findingFor(['dated', 'no_booking'], 'Wix', 2016)).toContain('© 2016, built on Wix');
    expect(findingFor(['dated', 'no_booking'], 'Wix', 2016)).toContain('I also could not find a way to book');
    expect(findingFor(['no_booking'], null, null)).toMatch(/^could not find a way to book or order online/);
    expect(findingFor([], null, null)).toBe('');
  });
});

describe('analyzeSite in the lead notes', () => {
  let app: TestApp;
  afterEach(() => app?.close());

  const fake = (report: Partial<SiteReport>) => async (url: string): Promise<SiteReport> => ({ url, problems: [], builder: null, year: null, finding: '', ...report });

  it('writes a finding line, replaces its own earlier one, and never overwrites a manual one', async () => {
    app = createTestApp({ now: '2026-10-20T10:00:00', modules: ['leads', 'templates'] });
    const svc = new LeadsService(app.ctx, undefined, fake({ problems: ['cert'], finding: 'noticed that A.' }));
    const lead = svc.create({ name: 'Bakery', channel: 'email', url: 'https://bakery.example', contact: 'a@bakery.example', notes: 'note' });
    const first = await svc.site.analyzeSite(lead.id);
    expect(first.lead.notes).toContain('finding: noticed that A.');
    expect(first.lead.notes).toContain('site-check [2026-10-20]: cert');

    const second = await new LeadsService(app.ctx, undefined, fake({ problems: ['no_mobile'], finding: 'noticed that B.' })).site.analyzeSite(lead.id);
    expect(second.lead.notes).toContain('finding: noticed that B.');
    expect(second.lead.notes).not.toContain('noticed that A.');
    expect(second.lead.notes.match(/site-check/g)).toHaveLength(1);

    const manual = svc.create({ name: 'Cafe', channel: 'email', url: 'https://cafe.example', notes: 'finding: written by hand' });
    const kept = await svc.site.analyzeSite(manual.id);
    expect(kept.lead.notes).toContain('finding: written by hand');
    expect(kept.lead.notes).not.toContain('noticed that A.');
    const forced = await svc.site.analyzeSite(manual.id, true);
    expect(forced.lead.notes).toContain('finding: noticed that A.');
  });

  it('refuses a lead without a site of its own and batches the rest', async () => {
    app = createTestApp({ now: '2026-10-20T10:00:00', modules: ['leads', 'templates'] });
    const svc = new LeadsService(app.ctx, undefined, fake({ problems: ['unreachable'], finding: 'noticed that C.' }));
    const insta = svc.create({ name: 'Insta only', channel: 'instagram', url: 'https://instagram.com/x' });
    await expect(svc.site.analyzeSite(insta.id)).rejects.toMatchObject({ code: 'VALIDATION' });
    svc.create({ name: 'One', channel: 'email', url: 'https://one.example' });
    svc.create({ name: 'Two', channel: 'email', url: 'https://two.example' });
    expect(await svc.site.analyzeBatch()).toEqual({ checked: 2, withFinding: 2, strong: 2 });
    expect(await svc.site.analyzeBatch()).toEqual({ checked: 0, withFinding: 0, strong: 0 });
  });
});

describe('what is being looked at right now', () => {
  let app: TestApp;
  afterEach(() => app?.close());

  it('lists a look at one lead while it runs, counts the batch, and is empty afterwards', async () => {
    app = createTestApp({ now: '2026-10-27T10:00:00', modules: ['leads', 'templates'] });
    let release: (r: SiteReport) => void = () => {};
    const slow = (url: string) => new Promise<SiteReport>((resolve) => (release = (r) => resolve({ ...r, url })));
    const svc = new LeadsService(app.ctx, undefined, slow);
    const changes: number[] = [];
    svc.onWork = () => changes.push(svc.activity().length);
    const lead = svc.create({ name: 'Slow Bakery', channel: 'email', url: 'https://slow.example', contact: 'a@slow.example' });

    const running = svc.checkOne(lead.id);
    expect(svc.activity()).toEqual([{ key: `site:${lead.id}`, kind: 'site', name: 'Slow Bakery', total: 0, done: 0 }]);
    release({ url: '', problems: ['cert'], builder: null, year: null, finding: 'noticed that A.' });
    await running;
    expect(svc.activity()).toEqual([]);
    expect(changes).toEqual([1, 0]);

    // the background pass reports how far it got
    svc.create({ name: 'One', channel: 'email', url: 'https://one.example' });
    svc.create({ name: 'Two', channel: 'email', url: 'https://two.example' });
    const seen: string[] = [];
    const batch = new LeadsService(app.ctx, undefined, async (url) => ({ url, problems: [], builder: null, year: null, finding: '' }));
    batch.onWork = () => seen.push(batch.activity().map((w) => `${w.kind}:${w.done}/${w.total}`).join(','));
    await batch.site.analyzeBatch();
    expect(seen[0]).toBe('screen:0/2');
    expect(seen.at(-2)).toBe('screen:2/2');
    expect(seen.at(-1)).toBe('');
  });
});

describe('screening: how strong a reason to write is', () => {
  let app: TestApp;
  afterEach(() => app?.close());

  const fake = (byUrl: Record<string, Partial<SiteReport>>) => async (url: string): Promise<SiteReport> => ({ url, problems: [], builder: null, year: null, finding: '', ...byUrl[url] });
  const make = (svc: LeadsService, name: string, extra: Partial<Parameters<LeadsService['create']>[0]> = {}) => svc.create({ name, channel: 'email', url: `https://${name.toLowerCase()}.example`, contact: `hi@${name.toLowerCase()}.example`, ...extra });

  it('queues strong leads, keeps weak ones, marks the ones without a site, and never deletes', async () => {
    app = createTestApp({ now: '2026-10-27T10:00:00', modules: ['leads', 'templates'] });
    const svc = new LeadsService(
      app.ctx,
      undefined,
      fake({
        'https://cert.example': { problems: ['cert'], finding: 'noticed that A.' },
        'https://dated.example': { problems: ['dated', 'no_booking'], finding: 'noticed that B.' },
        'https://fine.example': { problems: [] },
      }),
    );
    const cert = make(svc, 'Cert');
    const dated = make(svc, 'Dated');
    const fine = make(svc, 'Fine');
    const insta = svc.create({ name: 'Insta', channel: 'instagram', url: 'https://instagram.com/insta' });
    expect(svc.screenStats().counts.pending).toBe(4);

    const result = await svc.site.analyzeBatch();
    expect(result).toEqual({ checked: 3, withFinding: 2, strong: 1 });
    expect(svc.get(cert.id)).toMatchObject({ status: 'queued', screenState: 'strong', screenScore: 5 });
    expect(svc.get(dated.id)).toMatchObject({ status: 'new', screenState: 'weak', screenScore: 3 });
    expect(svc.get(fine.id)).toMatchObject({ status: 'new', screenState: 'weak', screenScore: 0 });
    expect(svc.get(insta.id)).toMatchObject({ status: 'new', screenState: 'nosite' });
    expect(svc.screenStats()).toMatchObject({ counts: { strong: 1, weak: 2, nosite: 1, pending: 0 }, active: 4 });
    expect(svc.list({ screens: ['weak'], sort: 'reason', limit: 10, offset: 0 }).items.map((l) => l.name)).toEqual(['Dated', 'Fine']);
  });

  it('searches the web once for leads without a site: a site that looks theirs goes back to the screening', async () => {
    app = createTestApp({ now: '2026-10-27T10:00:00', modules: ['leads', 'templates'] });
    const svc = new LeadsService(app.ctx, undefined, fake({ 'https://ciociacafe.pl': { problems: ['no_https'] } }));
    const own = svc.create({ name: 'Ciocia Café | kawa i ciasta', channel: 'instagram', city: 'Wrocław', url: 'https://instagram.com/ciocia' });
    const none = svc.create({ name: 'Zupełnie Nikt', channel: 'instagram', city: 'Wrocław', url: 'https://instagram.com/nikt' });
    await svc.site.analyzeBatch();
    expect(svc.get(own.id).screenState).toBe('nosite');
    const results = (...hrefs: string[]) => `<html>${hrefs.map((h) => `<a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(h)}">x</a>`).join('')}</html>`;
    let calls = 0;
    app.http.handler = (url) => {
      calls += 1;
      return new Response(url.includes('Ciocia') ? results('https://www.facebook.com/ciocia', 'https://ciociacafe.pl/') : results('https://www.facebook.com/nikt'));
    };
    expect(await svc.site.searchNoSite(5)).toEqual({ searched: 2, found: 1 });
    expect(svc.get(own.id)).toMatchObject({ url: 'https://ciociacafe.pl/', screenState: 'pending' });
    expect(svc.get(none.id)).toMatchObject({ screenState: 'nosite' });
    // the one that was found is looked at like any other; the other is not searched again
    expect(await svc.site.analyzeBatch()).toMatchObject({ checked: 1 });
    expect(await svc.site.searchNoSite(5)).toEqual({ searched: 0, found: 0 });
    expect(calls).toBe(2);
  });

  it('offers the strongest reason first', async () => {
    app = createTestApp({ now: '2026-10-27T10:00:00', modules: ['leads', 'templates'] });
    const svc = new LeadsService(app.ctx, undefined, fake({ 'https://weakish.example': { problems: ['no_https'] }, 'https://dead.example': { problems: ['unreachable'] }, 'https://cert.example': { problems: ['cert'] } }));
    make(svc, 'Weakish');
    make(svc, 'Dead');
    make(svc, 'Cert');
    await svc.site.analyzeBatch();
    expect(svc.next([]).lead?.name).toBe('Dead');
    expect(svc.next([svc.next([]).lead!.id]).lead?.name).toBe('Cert');
  });

  it('flags a dead site for a manual "is it still open" check, and calls a site that went down "gone"', async () => {
    app = createTestApp({ now: '2026-10-27T10:00:00', modules: ['leads', 'templates'] });
    let down = false;
    const svc = new LeadsService(app.ctx, undefined, async (url) => ({ url, problems: down ? ['unreachable'] : ['no_https'], builder: null, year: null, finding: '' }));
    const lead = make(svc, 'Shop');
    await svc.site.analyzeBatch();
    expect(svc.get(lead.id)).toMatchObject({ screenState: 'strong', checkAlive: false });
    down = true;
    await svc.site.analyzeSite(lead.id);
    // it worked before and does not now: the business may have closed, so it is not offered
    expect(svc.get(lead.id)).toMatchObject({ screenState: 'gone', checkAlive: true });

    const never = make(svc, 'Never');
    await svc.site.analyzeSite(never.id);
    expect(svc.get(never.id)).toMatchObject({ screenState: 'strong', checkAlive: true });
  });

  it('looks at a stale lead again before offering it, and shelves it when the reason is gone', async () => {
    app = createTestApp({ now: '2026-10-27T10:00:00', modules: ['leads', 'templates'] });
    let fixed = false;
    let calls = 0;
    const svc = new LeadsService(app.ctx, undefined, async (url) => {
      calls += 1;
      return { url, problems: fixed ? [] : ['cert'], builder: null, year: null, finding: fixed ? '' : 'noticed that A.' };
    });
    const lead = make(svc, 'Cafe');
    await svc.site.analyzeBatch();
    expect(calls).toBe(1);
    // looked at today: no new look
    expect((await svc.nextFresh([])).lead?.name).toBe('Cafe');
    expect(calls).toBe(1);

    // eight days later the owner has fixed the certificate: the reason is gone, the lead goes back to the shelf
    app.clock.set('2026-11-04T10:00:00');
    fixed = true;
    const next = await svc.nextFresh([]);
    expect(calls).toBe(2);
    expect(next.lead).toBeNull();
    expect(svc.get(lead.id)).toMatchObject({ status: 'new', screenState: 'weak' });
  });

  it('reports sent and answered by niche, template and the strength of the reason', async () => {
    app = createTestApp({ now: '2026-10-27T10:00:00', modules: ['leads', 'templates'] });
    const svc = new LeadsService(app.ctx, undefined, fake({ 'https://a.example': { problems: ['cert'] }, 'https://b.example': { problems: [] } }));
    const a = make(svc, 'A', { niche: 'cafe' });
    const b = make(svc, 'B', { niche: 'bakery' });
    await svc.site.analyzeBatch();
    svc.markSent(a.id, 'initial', null, null);
    svc.markSent(b.id, 'initial', null, null);
    svc.update(a.id, { status: 'replied' });
    const o = svc.outcomes();
    expect(o.totals).toMatchObject({ sent: 2, answered: 1 });
    expect(o.byNiche).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'cafe', sent: 1, answered: 1 }), expect.objectContaining({ key: 'bakery', sent: 1, answered: 0 })]));
    expect(o.byReason.find((r) => r.key.startsWith('сильная'))).toMatchObject({ sent: 1, answered: 1 });
    expect(o.perDay).toHaveLength(14);
    expect(o.perDay[13]).toMatchObject({ day: '2026-10-27', sent: 2 });
  });
});

describe('site check: what the 2026-11-03 sample showed', () => {
  const vp = '<meta name="viewport" content="width=device-width">';
  const body = (s: string) => `<html><head>${vp}</head><body>${s}${' Fresh bread and coffee every morning.'.repeat(20)}</body></html>`;

  it('a Facebook link or an "Appointment Policy" link is not a way to book', () => {
    const r = analyzeHtml(body('<a href="https://facebook.com/x">Facebook</a> <a href="/info#appointmentcancellationpolicy">Appointment Policy</a> <a href="/contact">Contact Us</a>'), 2026);
    expect(r.problems).toContain('no_booking');
  });

  it('a real booking or order link counts', () => {
    expect(analyzeHtml(body('<a href="https://booksy.com/pl-pl/123">Rezerwuj</a>'), 2026).problems).not.toContain('no_booking');
    expect(analyzeHtml(body('<a class="btn" href="/x">Order Online</a>'), 2026).problems).not.toContain('no_booking');
    expect(analyzeHtml(body('<button>Book a class now!</button>'), 2026).problems).not.toContain('no_booking');
  });

  it('a broken comment shown as text is found', () => {
    expect(analyzeHtml(body('!-- Event snippet for Purchase conversion page --> <a href="/shop">Shop</a>'), 2026).problems).toContain('raw_code');
    expect(analyzeHtml(body('<!-- a normal comment --> <a href="/shop">Shop</a>'), 2026).problems).not.toContain('raw_code');
    // a page cut at the size limit inside a comment or a tag (gallowaylane.com): nothing a visitor sees
    expect(analyzeHtml('<html><body><p>Cakes for every wedding</p>\n<div class="x">\n  <!-- For Pages', 2026).problems).not.toContain('raw_code');
    expect(analyzeHtml('<html><body><p>Cakes for every wedding</p>\n<div class="index-section" data-x="1"', 2026).problems).not.toContain('raw_code');
  });

  it('a business that says it is closed is marked', () => {
    expect(analyzeHtml(body('We are temporarily closed. <a href="/shop">Shop</a>'), 2026).problems).toContain('closed');
  });
});

describe('screen: booking niches and closed businesses', () => {
  const rep = (problems: SiteReport['problems']): SiteReport => ({ url: 'x', problems, builder: null, year: null, finding: '' });
  it('no booking is a strong reason for a dentist, a weak one for a brewery', async () => {
    const { screenOf } = await import('./screen');
    expect(screenOf(rep(['no_booking']), null, 'dentist').state).toBe('strong');
    expect(screenOf(rep(['no_booking']), null, 'brewery').state).toBe('weak');
    expect(screenOf(rep(['closed']), null, 'cafe').state).toBe('gone');
  });
  it('what only the platform can change is no reason on a site builder, and old code nobody sees is none anywhere', async () => {
    const { screenOf } = await import('./screen');
    expect(screenOf(rep(['slow']), null, 'boutique').state).toBe('strong');
    expect(screenOf({ ...rep(['slow', 'outdated_cms', 'dated']), builder: 'Squarespace' }, null, 'boutique').state).toBe('weak');
    expect(screenOf({ ...rep(['broken_links']), builder: 'Squarespace' }, null, 'boutique').state).toBe('strong');
    expect(screenOf(rep(['outdated_cms', 'no_tel']), null, 'boutique').state).toBe('weak');
  });
});

describe('site check: florist shops and error pages (2026-11-03 review)', () => {
  const vp = '<meta name="viewport" content="width=device-width">';
  const body = (s: string) => `<html><head>${vp}</head><body>${s}${' Fresh flowers delivered daily.'.repeat(20)}</body></html>`;
  it('a cart or product pages are a way to order', () => {
    expect(analyzeHtml(body('<a href="/cart">View Cart (0)</a>'), 2026).problems).not.toContain('no_booking');
    expect(analyzeHtml(body('<a href="/flower/x/1">Breezy</a><a href="/products/rose">Rose</a>'), 2026).problems).not.toContain('no_booking');
    expect(analyzeHtml(body('<a href="#">Our Shop</a>'), 2026).problems).not.toContain('no_booking');
  });
});

describe('site check: barber sites of the 2026-11-04 review', () => {
  const pad = '<p>' + 'Traditional barber, hot towel shaves and beard trims in a historic house. '.repeat(8) + '</p>';
  it('sees a «Schedule Now» link and a Schedulista widget as booking (Garrow Barbering)', () => {
    expect(hasBookingLink('<nav><a href="/services/">Schedule Now</a></nav>')).toBe(true);
    expect(hasBookingLink('<iframe src="https://www.schedulista.com/schedule/shop1?mode=widget"></iframe>')).toBe(true);
    expect(analyzeHtml(`<html><meta name="viewport"><body>${pad}<a href="/services/">Schedule Now</a></body></html>`, 2026).problems).not.toContain('no_booking');
  });
  it('reads a big builder page that only says «Launching Soon» as no site at all (Pemberly Barbers)', () => {
    const scripts = '<script>' + 'x'.repeat(80_000) + '</script>';
    const r = analyzeHtml(`<html><meta name="viewport"><body>${scripts}<h1>Launching Soon</h1><p>Contact Us. Drop us a line! Sign up for our email list.</p></body></html>`, 2026);
    expect(r.problems).toContain('parked');
    expect(r.problems).not.toContain('no_booking');
  });
});

describe('site check: yoga studios book through Momence and Mindbody (2026-11-04)', () => {
  it('sees a Momence schedule embed as booking', () => {
    expect(hasBookingLink('<iframe src="https://momence.com/plugin/host-schedule/123"></iframe>')).toBe(true);
    expect(hasBookingLink('<a href="https://momence.com/s/123">Classes</a>')).toBe(true);
  });
});

describe('dental booking (2026-11-04 practice run)', () => {
  it('sees CareStack online appointments and a «Get a FREE Consult» button', () => {
    expect(hasBookingLink('<a href="https://patientportal-cs5.carestack.com/?dn=x#/online-appointments/select-reason">Request</a>')).toBe(true);
    expect(hasBookingLink('<a href="/free-consult" class="btn cta-btn">Get a FREE Consult</a>')).toBe(true);
    expect(hasBookingLink('<a href="/patient-information/#appointmentcancellationpolicy">Appointment Policy</a>')).toBe(false);
  });
});

describe('shops drawn by script (2026-11-04 practice run 2)', () => {
  it('sees Ecwid, Wix Restaurants ordering and an «order inquiry» page', () => {
    expect(hasBookingLink('<script src="https://app.multiscreenstore.com/script.js?100378832"></script>')).toBe(true);
    expect(hasBookingLink('{"url":"https://static.parastorage.com/services/restaurants-orders-ooi/1.391.0/CheckoutDeliveryOptionsViewerWidget.bundle.min.js"}')).toBe(true);
    expect(hasBookingLink('<a href="/orderinquiry">Order Inquiry</a>')).toBe(true);
    expect(hasBookingLink('<a href="/menu">Menu</a>')).toBe(false);
  });
});

describe('deeper booking check (2026-11-04, eval 19/19)', () => {
  it('names what it found, knows Wix Bookings and unknown portals, and does not take a Duda setting for a shop', () => {
    expect(bookingEvidence('<link href="https://siteassets.parastorage.com/x?appDefinitionIdToSiteRevision=%7B%2213d21c63-b5ec-5912-8397-c3a5ddb27a97%22">')).toBe('на странице Wix Bookings');
    expect(bookingEvidence(`rtCommonProps["ecommerce.ecwid.script"] = 'https://app.multiscreenstore.com/script.js';`)).toBeNull();
    expect(bookingEvidence('<a href="https://patientportal-cs5.carestack.com/?dn=x">Patient Portal</a>', 'https://redmereplace.com/')).toContain('carestack');
    expect(bookingEvidence('<a href="https://www.facebook.com/x">Facebook</a>', 'https://a.com/')).toBeNull();
    expect(bookingEvidence('<form><input type="text" name="preferred_date"></form>')).toContain('форма');
  });
  it('picks inner pages worth a second look, own host only, no policies or files', () => {
    const html = '<a href="/services/">Services</a><a href="/about">About</a><a href="https://other.com/book">Book</a><a href="/cancellation-policy">Book policy</a><a href="/menu.pdf">Menu</a><a href="/contact-us">Contact</a>';
    expect(secondLookPages(html, 'https://www.x.com/').map((u) => new URL(u).pathname)).toEqual(['/services/', '/contact-us']);
  });
});

describe('not a booking (2026-11-04 re-screen of the queue)', () => {
  it('a PDF order form does not count', () => {
    expect(bookingEvidence('<a href="/s/catering-order-form.pdf">catering order form</a>')).toBeNull();
    expect(bookingEvidence('<button>Book Now</button>')).not.toBeNull();
  });
});

describe('the queue follows the latest look (2026-11-04)', () => {
  let app: TestApp;
  afterEach(() => app?.close());
  it('a strong lead joins the queue and leaves it when booking is found after all', async () => {
    app = createTestApp({ now: '2026-11-04T10:00:00', modules: ['leads', 'templates'] });
    const fakeOf = (problems: SiteReport['problems']) => async (url: string): Promise<SiteReport> => ({ url, problems, builder: null, year: null, finding: problems.length ? 'noticed that x.' : '' });
    const lead = new LeadsService(app.ctx, undefined, fakeOf(['no_https'])).create({ name: 'Salon', channel: 'email', url: 'https://salon.example', contact: 'a@salon.example', niche: 'hair salon' });
    expect((await new LeadsService(app.ctx, undefined, fakeOf(['no_https'])).site.analyzeSite(lead.id)).lead.status).toBe('queued');
    expect((await new LeadsService(app.ctx, undefined, fakeOf([])).site.analyzeSite(lead.id)).lead.status).toBe('new');
  });
});

describe('a slow site on phones is a reason of its own (2026-11-05)', () => {
  let app: TestApp;
  afterEach(() => app?.close());
  const psi = (score: number, lcpMs: number) => Response.json({ lighthouseResult: { categories: { performance: { score } }, audits: { 'largest-contentful-paint': { numericValue: lcpMs } } } });
  const weakSite = async (url: string): Promise<SiteReport> => ({ url, problems: ['dated'], builder: null, year: 2018, finding: 'noticed that x.' });

  it('measures weak leads once with the key, turns a slow one into a strong lead with numbers, and keeps it on the next look', async () => {
    app = createTestApp({ now: '2026-11-05T10:00:00', modules: ['leads', 'templates'] });
    const svc = new LeadsService(app.ctx, undefined, weakSite);
    const slow = svc.create({ name: 'Slow Salon', channel: 'email', url: 'https://slow.example', contact: 'a@slow.example', niche: 'hair salon' });
    const fast = svc.create({ name: 'Fast Salon', channel: 'email', url: 'https://fast.example', contact: 'a@fast.example', niche: 'hair salon' });
    await svc.site.analyzeSite(slow.id);
    await svc.site.analyzeSite(fast.id);
    expect(svc.get(slow.id).status).toBe('new');
    expect(await svc.site.speedBatch()).toEqual({ checked: 0, slow: 0 }); // no key: Google is not asked
    app.ctx.secrets.set('pagespeed.key', 'test-key');
    app.http.handler = (url) => (url.includes('slow.example') ? psi(0.23, 9840) : psi(0.81, 1900));
    expect(await svc.site.speedBatch()).toEqual({ checked: 2, slow: 1 });
    const lead = svc.get(slow.id);
    expect(lead.status).toBe('queued');
    expect(lead.notes).toContain('pagespeed [2026-11-05]: 23/100, main content after 9.8 s');
    expect(lead.notes).toContain('takes about 9.8 seconds');
    expect(svc.get(fast.id).status).toBe('new');
    expect(await svc.site.speedBatch()).toEqual({ checked: 0, slow: 0 }); // each lead once
    const again = await svc.site.analyzeSite(slow.id);
    expect(again.problems).toContain('slow');
    expect(svc.get(slow.id).status).toBe('queued');
  });

  it('says the numbers in the finding', () => {
    expect(findingFor(['slow'], null, null, { score: 31, lcp: 7 })).toBe('noticed that on a phone your website takes about 7 seconds to show its main content (Google PageSpeed gives it 31 out of 100), so many visitors leave before it loads.');
  });
});

describe('a franchise is not a small business (2026-11-05)', () => {
  it('a site with its own franchise page is a chain and gives no finding', () => {
    const pad = '<p>' + 'Assisted stretching studio with certified trainers and great results for every body. '.repeat(8) + '</p>';
    const page = `<html><head><meta name="viewport" content="width=device-width"></head><body>${pad}<a href="https://kestrelplace.com/mila-franchise/">Mila Franchise</a></body></html>`;
    const r = analyzeHtml(page, 2026);
    expect(r.problems).toContain('chain');
    expect(findingFor(r.problems, null, null)).toBe('');
    expect(analyzeHtml(`<html><head><meta name="viewport" content="x"></head><body>${pad}<a href="/services">Services</a></body></html>`, 2026).problems).not.toContain('chain');
  });
});

describe('the country a site shows (05.11)', () => {
  const page = (body: string, head = '') => `<html><head>${head}</head><body>${body}</body></html>`;
  it('reads the street address, not the name of a city: Vancouver WA is the USA', () => {
    expect(siteCountry(page("East Vancouver's best donuts. (360) 555-0110 1825 SE 164th AVE #103 Vancouver WA 98683"), 'https://www.dotcrullers.com').country).toBe('US');
  });
  it('finds a Canadian business by province and postcode, a British one by domain, and trusts the structured address', () => {
    expect(siteCountry(page('Visit us: 123 Main St, Vancouver, BC V5L 1A1. Call (604) 555-0199'), 'https://shop.com').country).toBe('CA');
    expect(siteCountry(page('Hello'), 'https://bakery.co.uk').country).toBe('GB');
    expect(siteCountry(page('Hello', '<script type="application/ld+json">{"address":{"addressCountry":"Canada"}}</script>'), 'https://x.com').country).toBe('CA');
  });
  it('says nothing when the page does not say', () => {
    expect(siteCountry(page('Fresh bread every morning. Call the store.'), 'https://otterbread.com').country).toBeNull();
  });
});

describe('nextUrl', () => {
  const base = new URL('https://example.com/a/b');
  it('follows normal redirects, relative and absolute', () => {
    expect(nextUrl('/c', base)).toBe('https://example.com/c');
    expect(nextUrl('http://x.org/', base)).toBe('http://x.org/');
  });
  it('gives null for a broken or non-web Location instead of throwing (it crashed the app 29.11)', () => {
    expect(nextUrl('http://', base)).toBeNull();
    expect(nextUrl('https://exa mple .com:99999/', base)).toBeNull();
    expect(nextUrl('mailto:a@b.c', base)).toBeNull();
  });
});
