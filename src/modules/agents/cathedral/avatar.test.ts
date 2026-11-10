import { describe, expect, it } from 'vitest';
import { DEFAULT_AVATAR, readAvatar } from './avatar';

describe('avatar settings', () => {
  it('falls back to the default on nothing, on broken JSON and on a non-object', () => {
    expect(readAvatar(null)).toEqual(DEFAULT_AVATAR);
    expect(readAvatar('{not json')).toEqual(DEFAULT_AVATAR);
    expect(readAvatar('[1,2]')).toEqual(DEFAULT_AVATAR);
  });

  it('keeps known values and replaces unknown ones', () => {
    const a = readAvatar(JSON.stringify({ build: 'slim', head: 'crown-of-thorns', finish: 'gold', accent: '#000000', cape: false, extra: 1 }));
    expect(a.build).toBe('slim');
    expect(a.head).toBe(DEFAULT_AVATAR.head);
    expect(a.finish).toBe('gold');
    expect(a.accent).toBe(DEFAULT_AVATAR.accent);
    expect(a.cape).toBe(false);
    expect(a).not.toHaveProperty('extra');
  });

  it('clamps the height and cleans the name', () => {
    expect(readAvatar(JSON.stringify({ height: 9 })).height).toBe(1.15);
    expect(readAvatar(JSON.stringify({ height: -1 })).height).toBe(0.9);
    expect(readAvatar(JSON.stringify({ name: '  Zero\u0007 ' + 'x'.repeat(40) })).name.length).toBeLessThanOrEqual(24);
    expect(readAvatar(JSON.stringify({ name: '   ' })).name).toBe(DEFAULT_AVATAR.name);
  });
});
