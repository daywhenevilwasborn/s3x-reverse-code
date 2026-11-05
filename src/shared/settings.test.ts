import { describe, expect, it } from 'vitest';
import { OutreachSettingsSchema } from './settings';

describe('outreach settings', () => {
  it('keeps cold letters to Polish firms off unless the owner switches them on (2026-11-05)', () => {
    expect(OutreachSettingsSchema.parse({}).plCold).toBe(false);
    expect(OutreachSettingsSchema.parse({ plCold: true }).plCold).toBe(true);
  });
});
