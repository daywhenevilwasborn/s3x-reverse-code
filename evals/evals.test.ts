import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MockProvider } from '@main/system/mock-provider';
import { EvalFileSchema, runEvals } from './runner';

describe('evals (mock provider)', () => {
  it('passes every case in evals/cases.json', async () => {
    const file = EvalFileSchema.parse(JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8')));
    const report = await runEvals({ provider: () => new MockProvider(), file });
    const failed = report.results.filter((r) => !r.passed).map((r) => ({ id: r.id, failures: r.failures, answer: r.answer }));
    expect(failed).toEqual([]);
    expect(report.passed).toBe(file.cases.length);
  }, 60_000);
});
