import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageHeart } from './page-heart';

const never = () => new Promise<boolean>(() => undefined);

function heart(look: () => Promise<boolean>, working?: () => boolean) {
  const done: string[] = [];
  const it = new PageHeart({ look, working, load: () => done.push('load'), replace: () => done.push('replace'), log: { info: () => undefined, warn: () => undefined, error: () => undefined } });
  return { it, done };
}

describe('the window always has something in it', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('leaves a page that is there alone', async () => {
    const { it: h, done } = heart(async () => true);
    h.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(done).toEqual([]);
  });

  it('loads a page that never answers again, then makes the window anew, and stops there', async () => {
    const { it: h, done } = heart(never);
    h.start();
    await vi.advanceTimersByTimeAsync(33_000);
    expect(done).toEqual(['load']);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(done).toEqual(['load', 'replace']);
  });

  it('waits for a page that is only busy: the first start after an update is silent for five seconds', async () => {
    const { it: h, done } = heart(() => new Promise((answer) => setTimeout(() => answer(true), 5_400)));
    h.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(done).toEqual([]);
  });

  it('is content once the second load has helped', async () => {
    let there = false;
    const { it: h, done } = heart(async () => there);
    h.start();
    await vi.advanceTimersByTimeAsync(25_000);
    there = true;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(done).toEqual(['load']);
  });

  it('looks at once when the owner opens the window, and clicking on does not put it off', async () => {
    const { it: h, done } = heart(() => Promise.reject(new Error('gone')));
    h.asked();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(done).toEqual(['load']);
    for (let i = 0; i < 12; i++) {
      h.asked();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(done).toEqual(['load', 'replace']);
  });

  it('a page that is silent but at work is waited for, a minute and no longer', async () => {
    const slow = heart(() => new Promise((done) => setTimeout(() => done(true), 40_000)), () => true);
    slow.it.start();
    await vi.advanceTimersByTimeAsync(200_000);
    expect(slow.done).toEqual([]);

    const stuck = heart(never, () => true);
    stuck.it.start();
    await vi.advanceTimersByTimeAsync(79_000);
    expect(stuck.done).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(stuck.done).toEqual(['load']);
  });

  it('says nothing about a window that is gone', async () => {
    const { it: h, done } = heart(never);
    h.start();
    await vi.advanceTimersByTimeAsync(21_000);
    h.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(done).toEqual([]);
  });
});
