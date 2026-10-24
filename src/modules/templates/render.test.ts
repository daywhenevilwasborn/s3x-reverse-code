import { describe, expect, it } from 'vitest';
import { chooseTemplate, pickVariant, renderTemplate } from './render';

describe('template rendering', () => {
  it('fills placeholders and reports empty and unknown ones', () => {
    const result = renderTemplate('Dzień dobry, {name}! {niche} w {city}: {portfolio_url} {nme}', {
      name: 'Kawiarnia Ziarno',
      niche: 'kawiarnia',
      city: '',
      portfolio_url: 'https://s3x.example/portfolio',
    });
    expect(result.text).toBe('Dzień dobry, Kawiarnia Ziarno! kawiarnia w {city}: https://s3x.example/portfolio {nme}');
    expect(result.missing).toEqual(['city']);
    expect(result.unknown).toEqual(['nme']);
  });

  it('is case-insensitive for placeholder names and leaves other braces alone', () => {
    expect(renderTemplate('{NAME} {"json": 1}', { name: 'Ана' }).text).toBe('Ана {"json": 1}');
  });
});

describe('variant rotation', () => {
  const variants = [
    { id: 1, sort: 0, lastUsedAt: '2026-10-10T10:00:00Z' },
    { id: 2, sort: 1, lastUsedAt: null },
    { id: 3, sort: 2, lastUsedAt: '2026-10-12T10:00:00Z' },
  ];

  it('never repeats the previous variant back-to-back', () => {
    let previous: number | null = null;
    const usage = variants.map((v) => ({ ...v }));
    for (let i = 0; i < 9; i += 1) {
      const id = pickVariant(usage, previous);
      expect(id).not.toBe(previous);
      const used = usage.find((v) => v.id === id)!;
      used.lastUsedAt = `2026-10-15T10:0${i}:00Z`;
      previous = id;
    }
  });

  it('picks the least recently used variant first and handles single/empty lists', () => {
    expect(pickVariant(variants, null)).toBe(2);
    expect(pickVariant(variants, 2)).toBe(1);
    expect(pickVariant([{ id: 9, sort: 0, lastUsedAt: 'x' }], 9)).toBe(9);
    expect(pickVariant([], null)).toBeNull();
  });
});

describe('template choice', () => {
  const templates = [
    { id: 1, purpose: 'initial' as const, language: 'en' as const, channel: null, variantCount: 2 },
    { id: 2, purpose: 'initial' as const, language: 'pl' as const, channel: null, variantCount: 2 },
    { id: 3, purpose: 'initial' as const, language: 'pl' as const, channel: 'email' as const, variantCount: 1 },
    { id: 4, purpose: 'followup' as const, language: 'pl' as const, channel: null, variantCount: 0 },
  ];

  it('prefers language, then a channel-specific template', () => {
    expect(chooseTemplate(templates, { purpose: 'initial', language: 'pl', channel: 'email' })).toEqual({ templateId: 3, languageFallback: false });
    expect(chooseTemplate(templates, { purpose: 'initial', language: 'pl', channel: 'facebook' })).toEqual({ templateId: 2, languageFallback: false });
  });

  it('falls back to another language and ignores empty templates', () => {
    expect(chooseTemplate(templates, { purpose: 'initial', language: 'ru', channel: 'facebook' })).toEqual({ templateId: 1, languageFallback: true });
    expect(chooseTemplate(templates, { purpose: 'followup', language: 'pl', channel: 'email' })).toBeNull();
  });
});
