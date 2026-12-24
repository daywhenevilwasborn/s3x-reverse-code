import { describe, expect, it } from 'vitest';
import { plain } from '@modules/gigs/sources';
import { reachOf } from './reach';
import { charOf, onDomain } from './text';

describe('text from strangers', () => {
  it('a code that is no character does not stop the reading', () => {
    expect([charOf(8217), charOf(0x110000, '?'), charOf(0, '?'), charOf(Number.NaN, '?')]).toEqual(['’', '?', '?', '?']);
    expect(plain('Logo &#99999999; for a bakery &#8211; urgent')).toBe('Logo &#99999999; for a bakery – urgent');
  });

  it('knows an address on a domain from one that only carries its name', () => {
    expect(onDomain('https://api.groq.com/openai/v1', 'groq.com')).toBe(true);
    expect(['https://groq.com.example.org/', 'https://notgroq.com/', 'https://example.org/?to=groq.com', 'groq.com'].some((u) => onDomain(u, 'groq.com'))).toBe(false);
    expect(reachOf('https://m.me/northgate')).toEqual(['facebook']);
    expect(reachOf('https://steam.me/northgate')).toEqual(['site']);
  });
});
