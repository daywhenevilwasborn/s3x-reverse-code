import { describe, expect, it } from 'vitest';
import { SECRET_KEYS, SECRET_SCHEMAS } from '@shared/secrets';
import { KeyPool, resolveKey, splitKeys } from './keypool';

describe('key pool', () => {
  it('splits keys and drops duplicates', () => {
    expect(splitKeys('a,b;a, c')).toEqual(['a', 'b', 'c']);
    expect(splitKeys(null)).toEqual([]);
  });

  it('rotates, rests a refused key and frees it later', () => {
    const p = new KeyPool();
    const keys = ['a', 'b'];
    expect(p.available(1, keys, 0).map((k) => k.key)).toEqual(['a', 'b']);
    p.used(1, 0, 2);
    expect(p.available(1, keys, 0).map((k) => k.key)).toEqual(['b', 'a']);
    p.rest(1, 1, 100);
    expect(p.available(1, keys, 50).map((k) => k.key)).toEqual(['a']);
    p.rest(1, 0, 200);
    expect(p.allResting(1, 2, 50)).toBe(true);
    expect(p.nextFree(1, 2)).toBe(100);
    expect(p.allResting(1, 2, 100)).toBe(false);
  });

  it('a slot without its own key borrows the key of the same provider only', () => {
    const rows = [
      { slot: 2, base_url: 'https://api.groq.com/openai/v1' },
      { slot: 7, base_url: 'https://api.groq.com/openai/v1' },
      { slot: 4, base_url: 'https://openrouter.ai/api/v1' },
      { slot: 9, base_url: 'not a url' },
    ];
    const store: Record<number, string> = { 2: 'gsk_a', 4: 'or_b' };
    const get = (s: number): string | null => store[s] ?? null;
    expect(resolveKey(7, rows, get)).toBe('gsk_a');
    expect(resolveKey(4, rows, get)).toBe('or_b');
    expect(resolveKey(9, rows, get)).toBeNull();
    store[7] = 'gsk_own';
    expect(resolveKey(7, rows, get)).toBe('gsk_own');
  });

  it('every engine slot (1..12) has a storable key', () => {
    for (let slot = 1; slot <= 12; slot += 1) {
      const k = `agents.key.${slot}` as (typeof SECRET_KEYS)[number];
      expect(SECRET_KEYS).toContain(k);
      expect(SECRET_SCHEMAS[k].safeParse('abc').success).toBe(true);
    }
  });
});
