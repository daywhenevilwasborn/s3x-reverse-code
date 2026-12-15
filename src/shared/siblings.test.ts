import { describe, expect, it } from 'vitest';
import { brandKeys, domainRoot, siblingOf } from './siblings';

const lead = (id: number, name: string, url: string, city = 'Denver, CO') => ({ id, name, url, city });

describe('siblings: one business, one letter', () => {
  it('reads the brand core from the name and the domain', () => {
    expect(domainRoot('https://www.inkwellsouth.com/')).toBe('inkwellsouth');
    expect(domainRoot('instagram.com/inkwell')).toBe('');
    expect(brandKeys(lead(1, 'Inkwell Tattoo South', 'https://www.inkwellsouth.com/'))).toContain('inkwell');
  });

  it('finds the sister shop in the same city (the Inkwell case of 04.11)', () => {
    const contacted = [lead(124, 'Inkwell Tattoo South', 'https://www.inkwellsouth.com/')];
    expect(siblingOf(lead(127, 'Inkwell Tattoo', 'https://www.inkwelltattoo.com/'), contacted)?.id).toBe(124);
  });

  it('leaves separate businesses alone', () => {
    const contacted = [lead(124, 'Inkwell Tattoo South', 'https://www.inkwellsouth.com/')];
    expect(siblingOf(lead(130, 'Millbrook American Tattoo', 'https://www.millbrookamerican.com/'), contacted)).toBeNull();
    // same brand words in another city: a different shop
    expect(siblingOf(lead(127, 'Inkwell Tattoo', 'https://www.inkwelltattoo.com/', 'Austin, TX'), contacted)).toBeNull();
    // only generic words in common
    expect(siblingOf(lead(2, 'The Tattoo Studio', 'https://thetattoostudio.com'), [lead(3, 'Tattoo Studio South', 'https://tattoostudiosouth.com')])).toBeNull();
  });

  it('does not take a place name for a brand: another trade on the same street is another business (11.12)', () => {
    const sf = (id: number, name: string, url: string, niche: string) => ({ id, name, url, city: 'San Francisco, CA', niche });
    const contacted = [sf(2108, 'Brindle tattoo', 'https://www.brindletattoo.org/', 'tattoo studio')];
    expect(siblingOf(sf(2206, 'Brindle Dental Group', 'https://brindledentalgroup.com/', 'dentist'), contacted)).toBeNull();
    expect(siblingOf(sf(2216, 'The Optician', 'https://brindleoptician.com', 'optician'), contacted)).toBeNull();
    expect(siblingOf(sf(2445, 'Brindle Lab Guest House', 'https://www.brindlelabguesthouse.org/', 'guest house / B&B'), contacted)).toBeNull();
    const sd = (id: number, name: string, url: string, niche: string) => ({ id, name, url, city: 'San Diego, CA', niche });
    expect(siblingOf(sd(2044, 'Ashby Avenue Family Dental', 'https://www.ashbyavenuefamilydental.com/', 'dentist'), [sd(1991, 'Ashby Avenue Tattoo', 'https://www.ashbyavetattoo.com/', 'tattoo studio')])).toBeNull();
    // the same trade keeps the old rule (Inkwell), and an unknown trade is not compared
    expect(siblingOf({ ...lead(127, 'Inkwell Tattoo', 'https://www.inkwelltattoo.com/'), niche: 'tattoo studio' }, [{ ...lead(124, 'Inkwell Tattoo South', 'https://www.inkwellsouth.com/'), niche: 'tattoo' }])?.id).toBe(124);
    expect(siblingOf(lead(127, 'Inkwell Tattoo', 'https://www.inkwelltattoo.com/'), [{ ...lead(124, 'Inkwell Tattoo South', 'https://www.inkwellsouth.com/'), niche: 'tattoo' }])?.id).toBe(124);
  });

  it('two leads on one website are one business, whatever their names or trades (a chain\'s location pages)', () => {
    const sa = (id: number, name: string, url: string, niche: string) => ({ id, name, url, city: 'San Antonio, TX', niche });
    const contacted = [sa(1849, 'Brightsmile Dental & Braces', 'https://www.brightsmiledental.com/locations/texas/commerce-san-antonio/', 'dentist')];
    expect(siblingOf(sa(1852, 'Brightsmile Dental & Braces - San Antonio San Pedro', 'https://www.brightsmiledental.com/locations/texas/san-pedro-san-antonio/', 'orthodontist'), contacted)?.id).toBe(1849);
    // a page on a platform is nobody's own website
    expect(siblingOf(sa(5, 'Studio One', 'https://instagram.com/studio.one', 'yoga'), [sa(6, 'Other Place', 'https://instagram.com/other.place', 'yoga')])).toBeNull();
  });
});
