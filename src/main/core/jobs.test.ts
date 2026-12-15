import { describe, expect, it } from 'vitest';
import { BackgroundJobs } from './jobs';

describe('background jobs', () => {
  it('never runs a job over itself and counts the skipped pass', async () => {
    const jobs = new BackgroundJobs();
    let release: () => void = () => {};
    let started = 0;
    const spec = { id: 't.slow', label: 'медленная', firstMs: 3_600_000, everyMs: 3_600_000, run: () => new Promise<void>((r) => { started += 1; release = r; }) };
    jobs.every(spec);
    const first = jobs.runNow('t.slow', spec);
    await jobs.runNow('t.slow', spec); // the first is still going: skipped
    expect(started).toBe(1);
    expect(jobs.list()[0]).toMatchObject({ id: 't.slow', running: true, skipped: 1, runs: 0, everyMin: 60 });
    release();
    await first;
    expect(jobs.list()[0]).toMatchObject({ running: false, runs: 1 });
    jobs.cancelAll();
    expect(jobs.list()).toEqual([]);
  });

  it('a failing pass is reported and the job stays scheduled', async () => {
    const jobs = new BackgroundJobs();
    const seen: unknown[] = [];
    const spec = { id: 't.bad', label: 'плохая', firstMs: 3_600_000, everyMs: 60_000, run: () => { throw new Error('нет сети'); }, onError: (e: unknown) => seen.push(e) };
    jobs.every(spec);
    await jobs.runNow('t.bad', spec);
    expect(String(seen[0])).toContain('нет сети');
    expect(jobs.list()[0]).toMatchObject({ runs: 1, running: false });
    jobs.cancelAll();
  });
});
