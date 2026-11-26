import { describe, expect, it } from 'vitest';
import { AppBehaviorSettingsSchema, OutreachSettingsSchema } from './settings';

describe('outreach settings', () => {
  it('keeps cold letters to Polish firms off unless the owner switches them on (2026-11-05)', () => {
    expect(OutreachSettingsSchema.parse({}).plCold).toBe(false);
    expect(OutreachSettingsSchema.parse({ plCold: true }).plCold).toBe(true);
  });
});

describe('app look', () => {
  it('starts in the chrome-and-glass skin and can go back to the previous look', () => {
    expect(AppBehaviorSettingsSchema.parse({}).skin).toBe('chrome');
    expect(AppBehaviorSettingsSchema.parse({ skin: 'classic' }).skin).toBe('classic');
    expect(AppBehaviorSettingsSchema.parse({ skin: 'chrome-thin' }).skin).toBe('chrome-thin');
    expect(() => AppBehaviorSettingsSchema.parse({ skin: 'neon' })).toThrow();
    expect(AppBehaviorSettingsSchema.parse({}).plates).toBe('live');
    expect(AppBehaviorSettingsSchema.parse({ plates: 'image' }).plates).toBe('image');
  });
});
