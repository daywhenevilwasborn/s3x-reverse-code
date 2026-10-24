import { describe, expect, it } from 'vitest';
import { bestChannel, reachOf } from './reach';

describe('reachOf', () => {
  it('orders e-mail before Instagram before Facebook', () => {
    expect(reachOf('https://facebook.com/a https://instagram.com/a', 'hi@shop.pl')).toEqual(['email', 'instagram', 'facebook']);
    expect(bestChannel('https://facebook.com/a https://www.instagram.com/a')).toBe('instagram');
  });
  it('reads several links from one cell', () => {
    expect(reachOf('https://web.facebook.com/x/%20%20%20%20https://www.instagram.com/y/', '')).toEqual(['instagram', 'facebook']);
  });
  it('falls back to other for a phone or a website only', () => {
    expect(reachOf('', '523682317')).toEqual(['phone']);
    expect(bestChannel('https://salon.pl', '+48 275 435 698')).toBe('other');
    expect(reachOf('https://salon.pl', '+48 275 435 698')).toEqual(['phone', 'site']);
  });
  it('finds nothing in an empty lead', () => {
    expect(reachOf('', '')).toEqual([]);
  });
});
