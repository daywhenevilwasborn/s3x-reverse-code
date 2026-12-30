import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { LeadsService } from './service';
import { analyzeHtml, bookingEvidence, certKindOf, findingFor, nameTokens, namesBusiness, type SiteReport } from './site-check';
import { claimsOf, judge, outlived, quotedSpeed } from './presend';

const page = (head: string, body: string) => `<html><head>${head}${'<!-- pad -->'.repeat(60)}</head><body>${body}</body></html>`;
const vp = '<meta name="viewport" content="width=device-width">';
const report = (problems: SiteReport['problems'], extra: Partial<SiteReport> = {}): SiteReport => ({ url: 'https://x.example', problems, builder: null, year: null, finding: '', ...extra });

const SLOW = `Hi there, Lulu here. On a phone, x.com takes about 13.8 seconds to show its main content (Google PageSpeed gives it 13 out of 100), so visitors leave. I can fix it for $149. Would that be useful?

Lulu, madetobetouched
https://madetobetouched.pages.dev`;
const BOOK = "Hi! I'm Lulu. I looked at x.com and couldn't find a way to book or order online, so clients have to call. I can set up online booking for $129. Shall I?\n\nLulu, madetobetouched";
const CERT = "Hi! I'm Lulu. I noticed that x.com uses a self-signed HTTPS certificate, so browsers show visitors a \"Not secure\" warning. The site also has no mobile layout. Which first?\n\nLulu, madetobetouched";

describe('the site check sees what the 14.11 queue review found by hand', () => {
  it('a Square booking widget kept as escaped HTML by GoDaddy counts as booking (Bellamy City Barber)', () => {
    const html = page(vp, `<p>Book now!</p><div data-props="{&quot;html&quot;:&quot;&lt;script src=&#x27;https://square.site/appointments/buyer/widget/fw920/LP80&#x27;&gt;&lt;/script&gt;&quot;}"></div>${'Haircuts and shaves. '.repeat(30)}`);
    expect(bookingEvidence(html)).toMatch(/Square/);
    expect(analyzeHtml(html, 2026).problems).not.toContain('no_booking');
  });

  it('a domain that became a gambling page is «hijacked»: no finding, no letter (Carrick Clover Salon Suites)', () => {
    const html = page('<title>RTP SLOT: Link Alternatif Situs Bocoran Live RTP Slot Gacor</title>', `Daftar situs slot gacor hari ini, bocoran rtp live. ${'Main sekarang. '.repeat(40)}`);
    const r = analyzeHtml(html, 2026);
    expect(r.problems).toContain('hijacked');
    expect(findingFor(r.problems, null, null)).toBe('');
    // an ordinary page that mentions a word once is not spam
    expect(analyzeHtml(page(vp, `<title>Lucky Nails</title> We are next to the casino. ${'Manicure and pedicure. '.repeat(40)}`), 2026).problems).not.toContain('hijacked');
  });

  it('names the certificate problem as it is', () => {
    expect(certKindOf('DEPTH_ZERO_SELF_SIGNED_CERT self-signed certificate')).toBe('self_signed');
    expect(certKindOf('CERT_HAS_EXPIRED certificate has expired')).toBe('expired');
    expect(certKindOf("ERR_TLS_CERT_ALTNAME_INVALID Hostname/IP does not match certificate's altnames")).toBe('mismatch');
    expect(findingFor(['cert'], null, null, undefined, 'self_signed')).toMatch(/self-signed/);
    expect(findingFor(['cert'], null, null, undefined, 'expired')).toMatch(/has expired/);
    expect(findingFor(['cert'], null, null)).not.toMatch(/expired|does not match/);
  });

  it('knows whether the page names the business, by its distinctive words only', () => {
    expect(nameTokens('Bellamy City Barber LLC')).toEqual(['bellamy', 'city']);
    expect(nameTokens("Birchall's Bagels")).toEqual(['birchalls']);
    expect(nameTokens('The Barber Shop')).toEqual([]);
    const own = page('<title>Bellamy City Barber LLC</title>', `Welcome to Bellamy City. ${'Fades and beards. '.repeat(30)}`);
    expect(namesBusiness(own, 'Bellamy City Barber LLC')).toBe(true);
    expect(namesBusiness(page('<title>Birchall&#x27;s Bagels</title>', 'x '.repeat(200)), "Birchall's Bagels")).toBe(true);
    expect(namesBusiness(page('<title>RTP Slot Gacor</title>', 'slot '.repeat(200)), 'Carrick Clover Salon Suites')).toBe(false);
    expect(namesBusiness(page('', 'tiny'), 'Carrick Clover')).toBeUndefined();
    expect(namesBusiness(own, 'The Barber Shop')).toBeUndefined();
  });
});

describe('the last look before sending: the letter’s facts against the site now', () => {
  it('reads the facts a letter states, and the speed numbers it quotes', () => {
    expect(claimsOf(SLOW)).toEqual(['slow']);
    expect(claimsOf(BOOK)).toEqual(['no_booking']);
    // «Not secure» is what browsers say without HTTPS or with a bad certificate: either supports it
    expect(claimsOf(CERT)).toEqual(['cert', 'no_https', 'no_mobile']);
    expect(claimsOf('Hi. x.com now shows a domain parking page, so people cannot find you.')).toEqual(['unreachable']);
    expect(quotedSpeed(SLOW)).toEqual({ lcp: 13.8, score: 13 });
  });

  it('reads a broken image as a broken image, also with its file name, and never as a site that is down (11.12)', () => {
    // six letters the writers' check called a lie: the last look would have held them again
    expect(claimsOf('Hi,\n\nAn image on the hardwoodhue.com homepage doesn\'t load: "image-1.png".\n\nA visitor gets an empty spot.')).toEqual(['broken_media']);
    expect(claimsOf('Hi,\n\nOn the homepage of theglitterdolls.com, an image called "image-asset.jpeg" doesn\'t load.')).toEqual(['broken_media']);
    expect(claimsOf('Hi,\n\nOn the encoreshirts.com homepage, the image "blue-model.png" does not load.')).toEqual(['broken_media']);
    expect(claimsOf('Hi,\n\nOn the homepage of lumenry.com, an image file called "logo.svg" does not load.')).toEqual(['broken_media']);
    // the site itself is still the site
    expect(claimsOf('Hi,\n\npowerswellness.com doesn\'t load right now.')).toEqual(['unreachable']);
    expect(claimsOf('Hi,\n\nYour website doesn\'t load, so nobody sees the photos.')).toEqual(['unreachable']);
    expect(claimsOf('Hi,\n\nThe x.com homepage shows a parking page, and the photos are gone.')).toEqual(['unreachable']);
  });

  it('reads past an intro that starts with the name and stops at the signature (16.11, Penrow & Vance)', () => {
    const body =
      'Hi,\n\nThe x.com homepage still shows filler text from the site template: "Aenean eu leo quam".\n\nLulu here, I build and repair sites for small businesses.\n\nI also noticed the phone number can\'t be tapped to call.\n\nLulu, madetobetouched\nul. Przykładowa 1\n\nIf you\'d rather not hear from me, reply "no" and I won\'t write again.';
    expect(claimsOf(body)).toEqual(['placeholder', 'no_tel']);
    expect(claimsOf('Dzień dobry, na stronie widać tekst z szablonu.\n\nPozdrawiam,\nLulu\n\nnie da się kliknąć')).toEqual(['placeholder']);
    expect(claimsOf("Hi, filler text on x.com.\n\nLulu\n\ncan't be tapped")).toEqual(['placeholder']);
  });

  it('lets a letter go when every fact still holds', () => {
    expect(judge(BOOK, report(['no_booking'], { nameSeen: true })).ok).toBe(true);
    expect(judge(CERT, report(['cert', 'no_mobile'])).ok).toBe(true);
    expect(judge(SLOW, report([]), { score: 15, lcp: 12.9 }).ok).toBe(true);
    // the speed could not be measured now: the page is alive and the business is there, the letter goes
    expect(judge(SLOW, report([]), undefined)).toMatchObject({ ok: true, checked: expect.stringMatching(/перемерить не удалось/) });
  });

  it('holds a letter whose fact is gone, whose site is somebody else’s now, or whose numbers are stale', () => {
    expect(judge(BOOK, report([], { evidence: 'запись/заказ: на странице запись Square' }))).toMatchObject({ ok: false, reason: expect.stringMatching(/нет записи.*Square/) });
    expect(judge(BOOK, report(['no_booking', 'hijacked'])).reason).toMatch(/чужой сайт/);
    expect(judge(BOOK, report(['no_booking'], { nameSeen: false })).reason).toMatch(/нет названия/);
    expect(judge(BOOK, report(['closed'])).ok).toBe(false);
    expect(judge(BOOK, report(['blocked'])).ok).toBe(false);
    expect(judge(BOOK, report(['unreachable'])).reason).toMatch(/не открывается/);
    expect(judge(CERT, report(['no_mobile'])).ok).toBe(false);
    expect(judge(SLOW, report([]), { score: 71, lcp: 2.4 }).reason).toMatch(/уже не медленный/);
    expect(judge(SLOW, report([]), { score: 41, lcp: 9.3 }).reason).not.toMatch(/уже не медленный/); // 41/100 at 9.3 s is still slow
    // still slow, only the figures moved: the letter goes with today's numbers (23.12)
    const fresh = judge(SLOW, report([]), { score: 30, lcp: 6.1 });
    expect(fresh).toMatchObject({ ok: true, checked: expect.stringMatching(/цифры обновлены: было 13\/100, 13.8 с/) });
    expect(fresh.body).toContain('takes about 6.1 seconds to show its main content (Google PageSpeed gives it 30 out of 100)');
    expect(fresh.body!.replace('6.1', '13.8').replace('30 out of', '13 out of')).toBe(SLOW);
    expect(judge(SLOW, report([]), { score: 15, lcp: 14 }).body).toBeUndefined(); // the same numbers: nothing to change
    expect(judge(SLOW, report([]), { score: 20, lcp: 25 }).body).toContain('about 25 seconds');
    // figures in the subject, or a Polish letter: held as before
    expect(judge(SLOW, report([]), { score: 30, lcp: 6.1 }, 'x.com takes 13.8 seconds').reason).toMatch(/цифры в письме устарели/);
    const pl = 'Dzień dobry, x.pl ładuje się około 13,8 sekundy na telefonie (Google PageSpeed: 13 na 100). Naprawię to za 449 zł.';
    expect(judge(pl, report([]), { score: 30, lcp: 6.1 }).reason).toMatch(/цифры в письме устарели/);
    expect(judge('Hi, I can build you a new site. Interested?', report([])).reason).toMatch(/не понял/);
  });
});

describe('recheckBeforeSend writes what it saw to the lead', () => {
  let app: TestApp;
  afterEach(() => app?.close());

  it('holds the letter when booking appeared, lets it go when the fact holds, skips leads without a site', async () => {
    app = createTestApp({ now: '2026-11-14T10:00:00', modules: ['leads', 'templates'] });
    let problems: SiteReport['problems'] = ['no_booking'];
    const seen: (string | undefined)[] = [];
    const svc = new LeadsService(app.ctx, undefined, async (url, _y, name) => {
      seen.push(name);
      return { url, problems, builder: null, year: null, finding: '', nameSeen: true };
    });
    const lead = svc.create({ name: 'Bellamy City Barber', channel: 'email', url: 'https://bellamy.example', contact: 'a@bellamy.example' });
    expect(await svc.site.recheckBeforeSend(lead.id, BOOK)).toMatchObject({ ok: true });
    expect(seen).toEqual(['Bellamy City Barber']);
    problems = [];
    const held = await svc.site.recheckBeforeSend(lead.id, BOOK);
    expect(held.ok).toBe(false);
    const notes = svc.get(lead.id).notes.split('\n').filter((l) => l.startsWith('presend'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/НЕ ОТПРАВЛЕНО/);
    const noSite = svc.create({ name: 'Insta Only', channel: 'email', url: '', contact: 'b@x.example' });
    expect((await svc.site.recheckBeforeSend(noSite.id, BOOK)).ok).toBe(true);
  });

  it('a check that fails on the network holds the letter instead of guessing', async () => {
    app = createTestApp({ now: '2026-11-14T10:00:00', modules: ['leads', 'templates'] });
    const svc = new LeadsService(app.ctx, undefined, async () => {
      throw new Error('ECONNRESET');
    });
    const lead = svc.create({ name: 'Cafe', channel: 'email', url: 'https://cafe.example', contact: 'c@cafe.example' });
    expect(await svc.site.recheckBeforeSend(lead.id, BOOK)).toMatchObject({ ok: false, reason: expect.stringMatching(/не удалось перепроверить/) });
  });
});

describe('a waiting letter against the last look at its site', () => {
  const PHONE = { subject: 'a.example on a phone', body: 'Hi,\n\nOn a phone, a.example shows a shrunken desktop version of the page.\n\nLulu, madetobetouched', createdAt: '2026-12-20T14:53:00Z' };
  const seen = (problems: SiteReport['problems'], proof: number | undefined = 6) => ({ problems, builder: null, year: null, reachable: true, checkAlive: false, ...(proof ? { proof } : {}) });
  const LATER = '2026-12-24T19:22:00Z';
  it('is not true any more when a browser looked later and did not see the fault, or the business is closed', () => {
    expect(outlived(PHONE, seen(['no_https', 'no_booking']), LATER)).toMatch(/не подстроен под телефон.*не подтвердила/);
    expect(outlived(PHONE, seen(['no_mobile', 'closed']), LATER)).toMatch(/закрыт/);
    expect(outlived(PHONE, seen(['no_mobile', 'hijacked']), LATER)).toMatch(/чужой/);
  });
  it('stays when the fault is still there, the look is older or read only the code, the site did not answer, or only the speed is named', () => {
    expect(outlived(PHONE, seen(['no_mobile']), LATER)).toBeNull();
    expect(outlived(PHONE, seen([]), '2026-12-19T00:00:00Z')).toBeNull();
    expect(outlived(PHONE, seen([], 0), LATER)).toBeNull();
    expect(outlived(PHONE, null, null)).toBeNull();
    for (const p of ['blocked', 'unreachable', 'parked'] as const) expect(outlived(PHONE, seen([p]), LATER)).toBeNull();
    expect(outlived({ ...PHONE, subject: 'Speed', body: "Hi,\n\nGoogle's phone test (PageSpeed) gives a.example 23 out of 100.\n\nLulu, madetobetouched" }, seen([]), LATER)).toBeNull();
  });
});
