import { describe, expect, it } from 'vitest';
import { demoForNiche, fixOffer, fixOffers, foreignCountry, isOrderingNiche, likeness, LIKENESS_LIMIT, lintDraft, momentFor, splitDrafts, US_VOICE, voiceFor } from './letter-style';

const FOOTER = `Lulu, madetobetouched
https://madetobetouched.pages.dev
ul. Przykładowa 1, 00-001 Wrocław, Poland
If you'd rather not hear from me, reply "no" and I won't write again.`;

const goodUs = `## Лид #1: Yarrow Yoga
**Канал:** email
**Тема:** yarrow.yoga on a phone
**Текст:**
Hi,

On a phone, yarrow.yoga doesn't adapt to the screen, so someone looking for a class has to zoom and scroll sideways.

I'm Lulu, a web designer for small businesses. I can put together a simple site with your classes and a booking button. Interested?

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
Hi! Lulu here, an independent web designer working from Europe. I couldn't find a site for MAP Coffee. My work: madetobetouched.pages.dev. Want me to send it?`;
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
    expect(fixOffers(['no_tel', 'no_booking', 'dated'], 'us', 'dentist').map((o) => [o.problem, o.price])).toEqual([['no_booking', '$129'], ['no_tel', '$39'], ['dated', '$39']]);
    expect(fixOffer([], 'us')).toBeNull();
  });

  it('lint lets one list price through and stops any other', async () => {
    const { lintDraft } = await import('./letter-style');
    const foot = '\n\nLulu, madetobetouched / https://madetobetouched.pages.dev / ul. Przykładowa 1, 00-001 Wrocław, Poland / If you\'d rather not hear from me, reply "no" and I won\'t write again.';
    const mk = (t: string) => ({ heading: 'Лид #1: X', body: `**Тема:** booking on x.com\n**Текст:** Hi, I couldn't find a way to book online on x.com. I'm Lulu. ${t}${foot}` });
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
    expect(o?.what).toContain('find what slows your website down');
    // no promise we may not keep on their platform
    expect(o?.what).not.toMatch(/cach/i);
    // what the visitor sees (a blank screen) before what only gets in the way (no booking)
    expect(fixOffer(['no_booking', 'slow'], 'us', 'hair salon')?.problem).toBe('slow');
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
    expect(salon.map((o) => o.problem)).toEqual(['slow', 'no_https', 'no_booking']);
    expect(salon[2]!.also).toBe('no way to book online');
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
    const one = "Hi there, Lulu here, a freelance web designer based in Europe. On a phone dotcrullers.com takes about 30 seconds to show its main content, so many visitors leave. I can find what slows it down for $149. Should I go ahead?";
    const two = one.replace('dotcrullers.com takes about 30', 'ingramplace.com takes about 19.9');
    const other = "Hello from Europe, I'm Lulu, an independent web designer. Your site opens without HTTPS, so browsers mark it Not secure and some customers back off. I can switch it to HTTPS for $49, usually in a day or two. Would that be useful?";
    expect(likeness(one, two)).toBeGreaterThan(LIKENESS_LIMIT);
    expect(likeness(one, other)).toBeLessThan(LIKENESS_LIMIT);
  });
});

describe('letters that sell (16.11: 85 letters, 0 replies)', () => {
  const foot = '\n\nLulu, madetobetouched\nhttps://madetobetouched.pages.dev\nul. Przykładowa 1, 00-001 Wrocław, Poland\nIf you\'d rather not hear from me, reply "no" and I won\'t write again.';
  const mk = (subject: string, text: string) => ({ heading: 'Лид #1: X', body: `**Канал:** email\n**Тема:** ${subject}\n**Текст:**\n${text}${foot}` });

  it('wants their site in the first sentence, not us', () => {
    expect(lintDraft(mk('x.com on a phone', "Hi, I'm Lulu, an independent web designer working remotely from Europe. On a phone, x.com is slow."), 'us').join()).toMatch(/начинается с представления/);
    expect(lintDraft(mk('x.com on a phone', 'Hello from Europe, I\'m Lulu. x.com is slow.'), 'us').join()).toMatch(/начинается с представления/);
    expect(lintDraft(mk('x.com on a phone', 'Hi there,\n\nGoogle\'s phone test (PageSpeed) gives x.com 8 out of 100. I\'m Lulu, a web designer. Want me to fix it?'), 'us')).toEqual([]);
  });

  it('keeps the subject short, like a note from a person', () => {
    expect(lintDraft(mk('juniperco.com no ordering', 'Hi, I couldn\'t find a way to order online on x.com. I\'m Lulu.'), 'us').join()).toMatch(/диагноз/);
    expect(lintDraft(mk('x.com shows "Not secure"', 'Hi, x.com shows "Not secure". I\'m Lulu.'), 'us')).toEqual([]);
    expect(lintDraft(mk('ordering on x.com', 'Hi, I couldn\'t find a way to order online on x.com, which can cause them to go elsewhere. I\'m Lulu.'), 'us').join()).toMatch(/общая фраза/);
    expect(lintDraft(mk('Cresswell Coffee Roasters website speed on phones and more things', 'Hi, x.com is slow. I\'m Lulu.'), 'us').join()).toMatch(/тема длинная/);
  });

  it('the voice lines no longer open with who we are, and every question can be answered in one word', () => {
    for (const o of US_VOICE.open) expect(o).toMatch(/Lulu/);
    for (const o of US_VOICE.open) expect(o).not.toMatch(/^(?:Hi|Hello)/);
    for (const s2 of US_VOICE.slow) expect(s2).not.toMatch(/platform/);
  });
});

describe('the moment of their customer (16.11, practice 5)', () => {
  it('gives neighbouring leads different moments, by the kind of problem', () => {
    expect(momentFor('no_booking', true, 1)).not.toBe(momentFor('no_booking', true, 2));
    expect(momentFor('no_booking', false, 1)).toMatch(/book|slot|time/);
    expect(momentFor('no_https', false, 1)).toMatch(/browser|warning/);
    expect(momentFor('dated', false, 1)).toBeNull();
    // the cake is a bakery's: a florist that takes orders is told another moment; a brow bar books, it does not order (23.12)
    expect([0, 1, 2, 3, 4].map((id) => momentFor('no_booking', true, id, 'bakery')).some((m) => /cake/.test(m ?? ''))).toBe(true);
    expect([0, 1, 2, 3, 4].map((id) => momentFor('no_booking', true, id, 'florist')).some((m) => /cake/.test(m ?? ''))).toBe(false);
    expect(isOrderingNiche('brow bar')).toBe(false);
    expect(isOrderingNiche('browar rzemieślniczy')).toBe(true);
    expect(isOrderingNiche('brewery')).toBe(true);
  });

  it('flags a builder named as a problem and a long dash', () => {
    const foot = '\n\nLulu, madetobetouched\nul. Przykładowa 1\nreply "no"';
    const mk = (text: string) => ({ heading: 'Лид #1: X', body: `**Канал:** email\n**Тема:** ordering on x.com\n**Текст:**\n${text}${foot}` });
    expect(lintDraft(mk("Hi, I couldn't find a way to order online on x.com. I'm Lulu. I also noticed the GoDaddy template; happy to fix that too."), 'us').join()).toMatch(/конструктор/);
    expect(lintDraft(mk("Hi, I couldn't find a way to order online on x.com. I'm Lulu. I can do it — $129."), 'us').join()).toMatch(/тире/);
  });
});

describe('what the visitor sees comes first (16.11, Lelouch)', () => {
  it('sells a visible fault before a missing booking, and names the new faults', () => {
    expect(fixOffers(['no_booking', 'placeholder'], 'us', 'bakery').map((o) => o.problem)).toEqual(['placeholder', 'no_booking']);
    expect(fixOffers(['no_tel', 'broken_links', 'no_booking'], 'us', 'salon').map((o) => o.problem)).toEqual(['broken_links', 'no_booking', 'no_tel']);
    expect(fixOffer(['broken_media'], 'us')).toMatchObject({ price: '$49' });
    expect(fixOffer(['placeholder'], 'pl')).toMatchObject({ price: '119 zł' });
    expect(momentFor('placeholder', false, 3)).toMatch(/template|placeholder/);
  });

});

/*
 * (test in the owner's Gmail): the same letter from studio@ went to Spam with the madetobetouched.pages.dev link
 * and to the Inbox without it. The old rule «the portfolio link in every letter» is replaced: the first e-mail
 * carries no link; the two tests that wanted the link now want its absence.
 */
describe('no link in the first e-mail (01.12, Gmail spam test)', () => {
  const mk = (text: string) => ({ heading: 'Лид #1: X', body: `**Канал:** email\n**Тема:** ordering on x.com\n**Текст:**\n${text}\n\nLulu, madetobetouched\nul. Przykładowa 1\nreply "no"` });

  it('flags any link above the footer, not the plain domain of the lead', () => {
    expect(lintDraft(mk("Hi, I couldn't find a way to order online on x.com. I'm Lulu; my work: madetobetouched.pages.dev. Want it?"), 'us').join()).toMatch(/Спам/);
    expect(lintDraft(mk("Hi, I couldn't find a way to order online on x.com. I'm Lulu, see https://example.com/work. Want it?"), 'us').join()).toMatch(/Спам/);
    expect(lintDraft(mk("Hi, I couldn't find a way to order online on x.com. I'm Lulu. Want it?"), 'us')).toEqual([]);
  });

  it('no voice intro carries a link', () => {
    for (const o of US_VOICE.open) expect(o).not.toMatch(/pages\.dev|https?:/);
  });
});
