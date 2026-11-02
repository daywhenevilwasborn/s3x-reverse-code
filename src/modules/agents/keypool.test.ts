import { describe, expect, it } from 'vitest';
import { KeyPool, splitKeys } from './keypool';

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
});
