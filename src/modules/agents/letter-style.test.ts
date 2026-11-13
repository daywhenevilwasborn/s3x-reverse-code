import { describe, expect, it } from 'vitest';
import { demoForNiche, fixOffer, fixOffers, foreignCountry, likeness, LIKENESS_LIMIT, lintDraft, splitDrafts, US_VOICE, voiceFor } from './letter-style';

const FOOTER = `Lulu, madetobetouched
https://madetobetouched.pages.dev
ul. Przykładowa 1, 00-001 Wrocław, Poland
If you'd rather not hear from me, reply "no" and I won't write again.`;

const goodUs = `## Лид #1: Fern Yoga
**Канал:** email
**Тема:** Fern Yoga website on phones
**Текст:**
Hi, I'm Lulu, an independent web designer working remotely from Europe. On a phone, wickhamhouse.yoga doesn't adapt to the screen, so visitors may leave. I can build a free preview with your classes and a booking button. Want me to send it?

${FOOTER}`;

describe('letter style lint', () => {
  it('accepts a letter that follows the sent style', () => {
    const [b] = splitDrafts(goodUs);
    expect(lintDraft(b!, 'us')).toEqual([]);
  });

  it('flags prices, flattery, a missing footer and a missing subject in a USA draft', () => {
    const bad = `## Лид #2: Cafe
**Канал:** email
**Текст:**
Hi, I'm Lulu. Great work on your cafe! Starter $390. Want to see it?`;
    const issues = lintDraft(splitDrafts(bad)[0]!, 'us');
    expect(issues.join('|')).toContain('цена');
    expect(issues.join('|')).toContain('комплимент');
    expect(issues.join('|')).toContain('подвала');
    expect(issues.join('|')).toContain('темы');
  });

  it('does not want a footer in an Instagram draft', () => {
    const dm = `## Лид #3: MOB
**Канал:** instagram
**Текст:**
Hi! Lulu here, an independent web designer working from Europe. I couldn't find a site for MAP Coffee. Want me to send it?`;
    expect(lintDraft(splitDrafts(dm)[0]!, 'us')).toEqual([]);
  });

  it('keeps the Polish letter free of the American footer and of gendered first-person verbs', () => {
    const ok = `## Лид #4: Studio
**Канал:** instagram
**Текст:**
Dzień dobry! Piszę do Studio — własnej strony nie ma, tylko Instagram. Powstało pokazowe studio KRESKA: https://kreska-tatuaz.pages.dev. Strony od 1 500 zł. Pozdrawiam, Lulu · madetobetouched`;
    expect(lintDraft(splitDrafts(ok)[0]!, 'pl')).toEqual([]);
    const bad = `## Лид #5: Studio
**Текст:**
Dzień dobry! Zrobiłem stronę dla Was.

${FOOTER}`;
    const issues = lintDraft(splitDrafts(bad)[0]!, 'pl').join('|');
    expect(issues).toContain('американский подвал');
    expect(issues).toContain('родовая форма');
  });

  it('picks a demo that really exists for the niche', () => {
    expect(demoForNiche('studio tatuażu')).toContain('kreska-tatuaz');
    expect(demoForNiche('kwiaciarnia')).toContain('okwiat');
    expect(demoForNiche('coś innego')).toContain('madetobetouched');
  });
});

describe('fix offer (2026-11-03)', () => {
  it('picks the most visible fixable problem with its list price', async () => {
    const { fixOffer } = await import('./letter-style');
    expect(fixOffer(['no_booking'], 'us', 'dentist')).toMatchObject({ problem: 'no_booking', price: '$129' });
    expect(fixOffer(['no_booking'], 'us', 'bakery')?.what).toMatch(/ordering/);
    expect(fixOffer(['dated', 'no_booking', 'cert'], 'pl', 'salon')).toMatchObject({ problem: 'cert', price: '149 zł' });
    expect(fixOffer(['legacy', 'no_mobile'], 'us')).toBeNull();
    expect(fixOffer(['dated'], 'us')).toBeNull();
    expect(fixOffer(['dated', 'no_tel'], 'us')).toBeNull();
    const { fixOffers } = await import('./letter-style');
    expect(fixOffers(['no_tel', 'no_booking', 'dated'], 'us', 'dentist').map((o) => [o.problem, o.price])).toEqual([['no_booking', '$129'], ['dated', '$39'], ['no_tel', '$39']]);
    expect(fixOffer([], 'us')).toBeNull();
  });

  it('lint lets one list price through and stops any other', async () => {
    const { lintDraft } = await import('./letter-style');
    const foot = '\n\nLulu, madetobetouched / https://madetobetouched.pages.dev / ul. Przykładowa 1, 00-001 Wrocław, Poland / If you\'d rather not hear from me, reply "no" and I won\'t write again.';
    const mk = (t: string) => ({ heading: 'Лид #1: X', body: `**Тема:** Booking on x.com\n**Текст:** Hi, I'm Lulu. ${t}${foot}` });
    expect(lintDraft(mk('I can set up online booking for $129. Want me to do it?'), 'us')).toEqual([]);
    expect(lintDraft(mk('I can do it for $300.'), 'us').join()).toMatch(/не из прайса/);
    expect(lintDraft(mk('For $129 or $49.'), 'us').join()).toMatch(/больше одной цены/);
  });
});

describe('offer for a slow site (2026-11-05)', () => {
  it('offers to speed up the current site at the price list price', () => {
    const o = fixOffer(['slow'], 'us', 'hair salon');
    expect(o?.problem).toBe('slow');
    expect(o?.price).toBe('$149');
    expect(o?.what).toContain('find what slows your site down');
    // no promise we may not keep on their platform (05.11)
    expect(o?.what).not.toMatch(/cach/i);
    expect(fixOffer(['no_booking', 'slow'], 'us', 'hair salon')?.problem).toBe('no_booking');
  });
});

describe('letters of 05.11 evening: country, honesty, several problems, varied words', () => {
  it('a US mailbox never writes to a business whose site shows another country; unknown is fine', () => {
    expect(foreignCountry('us', 'site-check: slow\nстрана сайта: CA (BC V5L 1A1)')).toBe('CA');
    expect(foreignCountry('us', 'страна сайта: US (WA 98683)')).toBeNull();
    expect(foreignCountry('us', 'site-check: slow')).toBeNull();
    expect(foreignCountry('pl', 'страна сайта: DE (домен x.de)')).toBe('DE');
  });

  it('books only businesses whose clients book; names the other problems in a few words; sells the first', () => {
    expect(fixOffers(['no_booking', 'slow'], 'us', 'art gallery').map((o) => o.problem)).toEqual(['slow']);
    const salon = fixOffers(['no_https', 'no_booking', 'slow'], 'us', 'hair salon');
    expect(salon.map((o) => o.problem)).toEqual(['no_https', 'no_booking', 'slow']);
    expect(salon[1]!.also).toBe('no way to book online');
    expect(fixOffers(['no_booking'], 'us', 'bakery')[0]!.also).toBe('no way to order online');
    expect(fixOffer(['no_booking'], 'us', 'art gallery')).toBeNull();
  });

  it('gives each lead the least used opening, redesign line and question, different inside one batch', () => {
    const recent = [`${US_VOICE.open[0]} x ${US_VOICE.refresh[0]} ${US_VOICE.ask[0]}`, `${US_VOICE.open[1]} y ${US_VOICE.refresh[1]} ${US_VOICE.ask[1]}`];
    const a = voiceFor(7, recent);
    expect([US_VOICE.open[0], US_VOICE.open[1]]).not.toContain(a.open);
    expect([US_VOICE.ask[0], US_VOICE.ask[1]]).not.toContain(a.ask);
    const b = voiceFor(8, [...recent, `${a.open} ${a.refresh} ${a.ask}`]);
    expect(b.open).not.toBe(a.open);
    expect(US_VOICE.askMany).toContain(voiceFor(9, [], true).ask);
  });

  it('words the speed offer differently from the recent letters, never with a «caching» promise', () => {
    const recent = [`x ${US_VOICE.slow[0]} y`, `x ${US_VOICE.slow[1]} y`, `x ${US_VOICE.slow[2]} y`];
    const a = voiceFor(11, recent);
    expect(US_VOICE.slow.slice(3)).toContain(a.slow);
    const b = voiceFor(12, [...recent, a.slow]);
    expect(b.slow).not.toBe(a.slow);
    for (const s of US_VOICE.slow) {
      expect(s).not.toMatch(/cach/i);
      expect(s).toMatch(/PageSpeed/);
    }
  });

  it('measures how alike two letters are: copies near 1, different letters well under the limit', () => {
    const one = "Hi there, Lulu here, a freelance web designer based in Europe. On a phone lowellshop.com takes about 30 seconds to show its main content, so many visitors leave. I can find what slows it down for $149. Should I go ahead?";
    const two = one.replace('lowellshop.com takes about 30', 'ingramplace.com takes about 19.9');
    const other = "Hello from Europe, I'm Lulu, an independent web designer. Your site opens without HTTPS, so browsers mark it Not secure and some customers back off. I can switch it to HTTPS for $49, usually in a day or two. Would that be useful?";
    expect(likeness(one, two)).toBeGreaterThan(LIKENESS_LIMIT);
    expect(likeness(one, other)).toBeLessThan(LIKENESS_LIMIT);
  });
});
