import { describe, expect, it } from 'vitest';
import { moveOf } from './moved';

const kind = (from: string, to: string, name: string, named?: boolean): string | undefined => moveOf(from, to, name, named)?.kind;

describe('an address that leads to another domain', () => {
  it('the same business on its own new domain', () => {
    expect(moveOf('https://tspalakeside.example/', 'https://www.tbodyspa.example/', 'T Body & Foot Spa')).toEqual({ kind: 'own', url: 'https://www.tbodyspa.example/', host: 'tbodyspa.example' });
    expect(kind('old-salon.example', 'https://maple-salon.site.example/', 'Maple Salon')).toBe('own');
    // a new name, but the page still names the old one
    expect(kind('maplesalon.example', 'https://northroom.example/', 'Maple Salon', true)).toBe('own');
  });

  it('one place of a chain', () => {
    expect(kind('ninjalakeside.example', 'https://ninjachallenge.example/locations/lakeside-tx', 'Ninja Challenge', true)).toBe('branch');
  });

  it('somebody else', () => {
    expect(kind('riverbakery.oldhost.example', 'https://www.printers.example/webs-shutdown', 'River Bakery', false)).toBe('stranger');
    expect(kind('maplesalon.example', 'https://spinwin.example/', 'Maple Salon')).toBe('stranger');
  });

  it('the same site under another spelling has not moved', () => {
    for (const to of ['https://www.maple.example/', 'https://maple.example/en/home', 'https://shop.maple.example/', 'chrome-error://chromewebdata/']) expect(moveOf('maple.example', to, 'Maple'), to).toBeNull();
    expect(moveOf('shop.maple.example', 'https://maple.example/', 'Maple')).toBeNull();
  });
});
