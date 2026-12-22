import { describe, expect, it } from 'vitest';
import { letterFact, namelike, plainLinkWords } from './letter-facts';

describe('page names in link letters (22.12)', () => {
  it('tells a page name from a button’s words', () => {
    for (const w of ['Journal', 'Shop accessories', 'Event calendar', 'Contact us', 'Rides', 'Projects']) expect(namelike(w), w).toBe(true);
    for (const w of ['Learn more', 'Read more', 'Follow this link for more info!', 'Learn more about our used and', 'on rampbeginners', 'See the schedule', 'More info']) expect(namelike(w), w).toBe(false);
  });

  it('says «a link» for the queued letters drafted with a button’s words, and keeps real names', () => {
    const cases: [string, string][] = [
      ['The learn more about our used and link on ravellane.com', 'A link on ravellane.com'],
      ['Read more page on ainsleystudio.com', 'A link on ainsleystudio.com'],
      ['See the schedule page on fairlielane.com', 'A link on fairlielane.com'],
      ['On rampbeginners page on birchallworks.com', 'A link on birchallworks.com'],
      ['The journal link on eastonhouse.com', 'The journal link on eastonhouse.com'],
      ['Shop accessories page on sorrelworks.com', 'Shop accessories page on sorrelworks.com'],
      ['A link on tamsinhouse.com', 'A link on tamsinhouse.com'],
      ['Links on millbrookshop.com', 'Links on millbrookshop.com'],
      ['mallorylane.com on a phone', 'mallorylane.com on a phone'],
    ];
    for (const [s, want] of cases) expect(plainLinkWords(s, '').subject, s).toBe(want);
    const body = 'Hi,\n\nOne of the links on birchallworks.com, to the on rampbeginners page, opens an error page instead.\n';
    expect(plainLinkWords('x', body).body).toContain('One of the links on birchallworks.com opens an error page.');
    const kept = 'One of the links on a.com, to the shop page, opens an error page instead.';
    expect(plainLinkWords('x', kept).body).toBe(kept);
  });

  it('never cuts a long domain in the subject and never names a page by its button', () => {
    const f = letterFact({ problem: 'broken_links', seen: '«Follow this link for more info!» → /info', domain: 'greatbasinbicyclesandrepairshopreno.com', salt: 0 } as never);
    expect(f?.subject).toBe('a link on greatbasinbicyclesandrepairshopreno.com');
    expect(f?.fact).toContain('"Follow this link for more info!"');
  });
});
