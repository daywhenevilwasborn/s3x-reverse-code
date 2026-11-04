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
});
