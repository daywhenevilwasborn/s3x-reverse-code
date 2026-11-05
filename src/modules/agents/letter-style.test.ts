import { describe, expect, it } from 'vitest';
import { demoForNiche, fixOffer, lintDraft, splitDrafts } from './letter-style';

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
    expect(o?.what).toContain('speed up your current site');
    expect(fixOffer(['no_booking', 'slow'], 'us', 'hair salon')?.problem).toBe('no_booking');
  });
});
