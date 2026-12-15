import { describe, expect, it } from 'vitest';
import { MECHANICS, mechanicOfKind } from './mechanics';
import { MechanicsSchema } from './settings';

describe('mechanics', () => {
  it('lists every switch once, with its own journal prefix', () => {
    expect(MECHANICS.map((m) => m.id).sort()).toEqual(Object.keys(MechanicsSchema.shape).sort());
    const prefixes = MECHANICS.map((m) => m.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const p of prefixes) expect(p).toMatch(/^mech\.[a-z]+\.$/);
  });

  it('finds the mechanic of a journal kind', () => {
    expect(mechanicOfKind('mech.pain.raise')?.id).toBe('painLadder');
    expect(mechanicOfKind('notes.tag')).toBeNull();
  });
});
