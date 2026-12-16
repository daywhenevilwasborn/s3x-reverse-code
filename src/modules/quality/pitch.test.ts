import { describe, expect, it } from 'vitest';
import type { QualityReport } from './contract';
import { buildPitch } from './pitch';

const report = (...ids: string[]): QualityReport => ({
  id: 1, target: 'https://bakery.example', kind: 'url', startedAt: '', finishedAt: '', score: 50, pages: 1, files: 0, rendered: true,
  counts: { high: 0, medium: 0, low: 0 }, change: null, findings: ids.map((ruleId) => ({ ruleId, where: '/', count: 1 })),
});
const ids = (r: QualityReport): string[] => buildPitch(r, 'en').items.map((i) => i.ruleId);

describe('what a report says to a customer', () => {
  it('«a shrunken desktop version on a phone» only after the phone screen showed it', () => {
    expect(ids(report('seo.viewport.missing', 'seo.h1.missing'))).toEqual(['seo.h1.missing']);
    expect(ids(report('seo.viewport.missing', 'run.mobile.text.small'))).toEqual(['seo.viewport.missing']);
    expect(ids(report('seo.viewport.missing', 'run.mobile.overflow'))).toEqual(['seo.viewport.missing', 'run.mobile.overflow']);
  });
});
