import { describe, expect, it } from 'vitest';
import { judge, type SiteProblem, type SiteReport, unreadFacts } from '@modules/leads/api';
import { alsoFact, deadLinks, domainOf, letterFact, pinFact } from './letter-facts';
import { fixOffers } from '@shared/fix-offers';
import { lintDraft, voiceFor } from './letter-style';

const D = 'rose-garden-massage.example';
const speed = { score: 23, lcp: 11.4 };
const SEEN: Partial<Record<SiteProblem, string>> = {
  broken_links: '«Trial Lesson» → /trial-lesson',
  placeholder: '"Lorem ipsum dolor sit amet"',
  raw_code: '"<!-- hero starts -->"',
  broken_media: 'team.jpg, door.png',
};
const SCREEN = 'trial lesson about us gallery lorem ipsum dolor sit amet <!-- hero starts --> ';
const MAIN: SiteProblem[] = ['broken_links', 'placeholder', 'raw_code', 'broken_media', 'no_booking', 'slow', 'cert', 'no_https', 'no_mobile'];

describe('the first sentence of a US letter, written by code', () => {
  it('passes the last check before sending in every variant, and the subject with it', () => {
    for (const problem of MAIN) {
      for (const ordering of [true, false])
        for (let salt = 0; salt < 6; salt += 1) {
          const made = letterFact({ problem, domain: D, ordering, salt, speed, ...(SEEN[problem] ? { seen: SEEN[problem]! } : {}) })!;
          const offer = fixOffers([problem], 'us', ordering ? 'bakery' : 'massage')[0]!;
          const v = voiceFor(salt, []);
          const body = `Hi,\n\n${made.fact}\n\nSomeone who looks for you tonight has to call tomorrow.\n\n${v.open}\n\nI can ${made.what ?? offer.what}, for ${offer.price}, usually in 1–2 days.\n\n${v.refresh}\n\n${v.ask}\n\nLulu, madetobetouched\nul. Przykładowa 1, 00-001 Wrocław, Poland\n\nIf you'd rather not hear from me, reply "no" and I won't write again.`;
          const report: SiteReport = { url: `https://${D}/`, problems: [problem], builder: null, year: null, finding: '', screen: SCREEN };
          const verdict = judge(body, report, speed, made.subject);
          expect(verdict.reason, `${problem}: ${made.fact}`).toBe('');
          expect(unreadFacts(body), made.fact).toEqual([]);
          expect(made.subject.length).toBeLessThanOrEqual(60);
          const issues = lintDraft({ heading: 'Лид #1: X', body: `**Канал:** email\n**Тема:** ${made.subject}\n**Текст:**\n${body}` }, 'us');
          expect(issues, made.subject).toEqual([]);
        }
    }
  });

  it('names a link as it stands on the page, and never by its address', () => {
    const one = (seen: string, salt = 0) => letterFact({ problem: 'broken_links', seen, domain: D, ordering: false, salt })!;
    expect(one('«Trial Lesson» → /trial-lesson').fact).toBe(`The "Trial Lesson" link on ${D} opens an error page.`);
    expect(one('«Trial Lesson» → /trial-lesson').what).toContain('fix that link');
    // a picture link has no name on the screen: the topic of its page, as words, without quotes
    expect(one('/spindle-bike-bags').fact).toBe(`One of the links on ${D}, to the spindle bike bags page, opens an error page instead.`);
    expect(one('/p/8f3a91').fact).toBe(`One of the links on ${D} opens an error page.`);
    // two buttons with the same words are one name to the reader, never «"LEARN MORE" and "LEARN MORE" both»
    expect(one('«LEARN MORE» → /pricing, «Learn more» → /classes').fact).toBe(`The "LEARN MORE" link on ${D} opens an error page.`);
    const two = one('«Menu, drinks» → /menu, «Events» → /events-2');
    expect(two.fact).toBe(`The "Menu, drinks" and "Events" links on ${D} both open an error page.`);
    expect(two.what).toBeUndefined();
    expect(deadLinks('/massage')).toEqual([{ label: '', topic: 'massage' }]);
  });

  it('keeps the number: one image is not «images»', () => {
    const media = (seen: string) => letterFact({ problem: 'broken_media', seen, domain: D, ordering: false, salt: 0 })!.fact;
    expect(media('door.png')).toBe(`One of the images on ${D} doesn't load.`);
    expect(media('door.png, team.jpg')).toBe(`Two of the images on ${D} don't load.`);
    expect(alsoFact('broken_links', '/menu', 'links that lead to an error page')).toBe('a link that leads to an error page');
    expect(alsoFact('broken_links', '/menu, /team', 'links that lead to an error page')).toBe('links that lead to an error page');
  });

  it('says nothing it has no numbers or words for', () => {
    expect(letterFact({ problem: 'slow', domain: D, ordering: false, salt: 1 })).toBeNull();
    expect(letterFact({ problem: 'placeholder', domain: D, ordering: false, salt: 1 })).toBeNull();
    expect(letterFact({ problem: 'flash', domain: D, ordering: false, salt: 1 })).toBeNull();
    expect(domainOf('www.Shop.example/about')).toBe('shop.example');
  });

  it('has the words for a site that offers no fix from the price list (a new site is the offer)', () => {
    for (const problem of ['unreachable', 'legacy'] as const)
      for (let salt = 0; salt < 4; salt += 1) {
        const made = letterFact({ problem, domain: D, ordering: false, salt })!;
        const body = `Hi,\n\n${made.fact}\n\nI can put together a simple site with your real services.\n\nInterested?`;
        const report: SiteReport = { url: `https://${D}/`, problems: problem === 'legacy' ? ['legacy', 'no_mobile'] : [problem], builder: null, year: null, finding: '' };
        expect(judge(body, report, null, made.subject).reason, made.fact).toBe('');
      }
  });
});

describe('the ready sentence stands in the letter whatever the model made of it', () => {
  const ready = { fact: "I couldn't find a way to book online on rose.example.", subject: 'booking on rose.example' };
  const draft = (text: string) => `## Лид #7: Rose\n**Канал:** email\n**Причина (из проверки):** no_booking\n**Тема:** Rose has no booking!\n**Текст:**\n${text}`;
  const tail = 'A client who finds you at 11 pm has to remember to call tomorrow.\n\nShall I take care of it?';

  it('replaces the subject and an «improved» first sentence, and leaves the rest', () => {
    const out = pinFact(draft(`Hi there,\n\nI couldn't find a way to book online on rose.example, as the check noted "could not find a way".\n\n${tail}`), ready);
    expect(out).toBe(`## Лид #7: Rose\n**Канал:** email\n**Причина (из проверки):** no_booking\n**Тема:** booking on rose.example\n**Текст:**\nHi there,\n\n${ready.fact}\n\n${tail}`);
  });

  it('keeps the moment that stood in the same paragraph, and a draft that was right already', () => {
    const out = pinFact(draft(`Hi,\nI couldn't find a way to book online. Someone between meetings has to call you.\n\nShall I take care of it?`), ready);
    expect(out).toContain(`Hi,\n\n${ready.fact}\n\nSomeone between meetings has to call you.\n\nShall I take care of it?`);
    const right = draft(`Hi,\n\n${ready.fact}\n\n${tail}`).replace('Rose has no booking!', ready.subject);
    expect(pinFact(right, ready)).toBe(right);
  });

  it('does not make a letter out of a refusal', () => {
    const no = '## Лид #7: Rose\nПропущены: #7 — это страница филиала сети';
    expect(pinFact(no, ready)).toBe(no);
  });
});
