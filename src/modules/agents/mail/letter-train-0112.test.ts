import { describe, expect, it } from 'vitest';
import { whyNotWrite } from '../../leads/signals-shared';
import { lintDraft } from './letter-style';
import { notWorthWhy, tidySubject } from './letter-text';

const draft = (text: string, subject = 'mayflylife.com homepage') => ({ heading: 'Лид #1: X', body: `**Канал:** email\n**Тема:** ${subject}\n**Текст:**\n${text}\n\nLulu, madetobetouched\nul. Przykładowa 1, 00-001 Wrocław, Poland\n\nIf you'd rather not hear from me, reply "no" and I won't write again.` });

describe('who is worth a letter (01.12, the held letters of the night)', () => {
  it('not a directory page, not a chain branch, not only «no booking» on a dead site', () => {
    expect(whyNotWrite('https://northgate-tattoo-supply.thenearest.org/', ['no_booking'], 0)).toMatch(/не их сайт/);
    expect(whyNotWrite('https://www.brightsmiledental.com/locations/texas/commerce-san-antonio/', ['slow'], 6)).toMatch(/филиала/);
    expect(whyNotWrite('https://mykita.com/en/shops/los-angeles', ['slow'], 0)).toMatch(/филиала/);
    expect(whyNotWrite('https://lens.example/en/our-shops/upper-side', ['slow'], 5)).toMatch(/филиала/);
    // the place is in the page's address, not in the site's: one studio of a bigger business
    expect(whyNotWrite('https://twirlschool.example/lakeside', ['slow'], 5, 'en', 'Twirl School Lakeside')).toMatch(/филиала/);
    expect(whyNotWrite('https://beatbox.example/atlanta', ['broken_links'], 12, 'en', 'Beatbox Games Atlanta, GA')).toMatch(/филиала/);
    expect(whyNotWrite('https://lakesidetwirl.example/', ['slow'], 5, 'en', 'Twirl School Lakeside')).toBeNull();
    expect(whyNotWrite('https://twirl.example/pilates', ['slow'], 5, 'en', 'Twirl Pilates')).toBeNull();
    expect(whyNotWrite('https://calendar.artsboston.org/organization/fenwick-galleries/', ['no_mobile'], 6)).toMatch(/каталоге/);
    expect(whyNotWrite('https://www.corwinvale.com/', ['no_booking', 'no_tel'], 0)).toMatch(/без признаков жизни/);
    // a busy site without booking, or one with a visible fault, is still written to
    expect(whyNotWrite('https://studio.example/', ['no_booking'], 4)).toBeNull();
    expect(whyNotWrite('https://mayflylife.com/', ['raw_code'], 7)).toBeNull();
  });

  it('the outbox asks the same from the lead stored detail', () => {
    expect(notWorthWhy('https://www.corwinvale.com/', JSON.stringify({ problems: ['no_booking'], signals: { googleAds: false, metaAds: false, schema: [], aiBlocked: [], agency: null, words: 300, h1: true, traffic: 'no' } }))).toMatch(/записи/);
    expect(notWorthWhy('https://x.example/', JSON.stringify({ problems: ['no_booking'], signals: { googleAds: true, metaAds: true, schema: [], aiBlocked: [], agency: null, words: 300, h1: true } }))).toBeNull();
    expect(notWorthWhy('https://x.example/', 'not json')).toBeNull();
  });
});

describe('the subject as a person writes it (01.12)', () => {
  it('keeps the closing quote and leaves a domain lower case', () => {
    expect(tidySubject('wickhamplace.com shows "Not secure')).toBe('wickhamplace.com shows "Not secure"');
    expect(tidySubject('glossworks.com on a phone')).toBe('glossworks.com on a phone');
    expect(tidySubject('booking at Norland\'s Barber Shop')).toBe("Booking at Norland's Barber Shop");
    expect(tidySubject('"ordering on site.com"')).toBe('Ordering on site.com');
  });
});

describe('the layout of a letter (01.12)', () => {
  it('flags one solid block and a data line pasted in', () => {
    const block = draft(
      "Hi,\n\nThe homepage of drmayaoakes.com still says \"click to edit\", so the page looks unfinished.\n\nI'm Lulu, a freelance web designer working remotely from Poland. I can replace the leftover template text with real text about your business and check the other pages for the same, for $39, usually in 1–2 days. I also noticed the phone number can't be tapped to call; happy to fix that too. A complete new site is the other option, if you've been thinking about one.\n\nWhich one matters most to you?",
    );
    expect(lintDraft(block, 'us').join('\n')).toMatch(/сплошной абзац/);
    const pasted = draft('Hi,\n\n"the security certificate of your website has expired, so browsers warn visitors"\n\nWhen I open harrowhub.com, the browser shows a "Not secure" warning.\n\nI\'m Lulu, a web designer.\n\nShall I fix it?');
    expect(lintDraft(pasted, 'us').join('\n')).toMatch(/кусок данных/);
    const clean = draft("Hi,\n\nThe homepage of mayflylife.com shows \"{{item_count}}\" as plain text.\n\nSomeone about to buy a pair of frames sees code first.\n\nI'm Lulu, a web designer for small businesses. I can remove the stray code, for $39, usually in 1–2 days.\n\nWant it sorted this week?");
    expect(lintDraft(clean, 'us')).toEqual([]);
  });
});

describe('a subject that opens with a quote (01.12)', () => {
  it('keeps both quotes', () => {
    expect(tidySubject('"click to edit" on drmayaoakes.com')).toBe('"click to edit" on drmayaoakes.com');
  });
});

describe('an e-mail that names Facebook (01.12)', () => {
  it('is still an e-mail', () => {
    const t = draft("Hi,\n\nGoogle's phone test (PageSpeed) gives x.com 32 out of 100.\n\nYou run ads on Google and Facebook, and someone who taps one is unlikely to wait.\n\nI'm Lulu, a web designer. I can fix it, for $149, usually in 1–2 days.\n\nShall I?");
    expect(lintDraft(t, 'us')).toEqual([]);
  });
});
