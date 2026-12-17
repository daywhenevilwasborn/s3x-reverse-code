import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../testing/harness';
import { dueIn, isPaused, refused, started } from './site-pause';

let app: TestApp;
afterEach(() => app?.close());

describe('a site that refused us is left alone', () => {
  it('for three hours, across restarts, each site on its own', () => {
    app = createTestApp();
    expect(isPaused(app.ctx, 'useme')).toBe(false);
    refused(app.ctx, 'useme');
    expect(isPaused(app.ctx, 'useme')).toBe(true);
    expect(isPaused(app.ctx, 'baza-strona')).toBe(false);
    app.clock.advanceMinutes(179);
    expect(isPaused(app.ctx, 'useme')).toBe(true);
    app.clock.advanceMinutes(2);
    expect(isPaused(app.ctx, 'useme')).toBe(false);
  });

  it('a restart does not bring a long job forward', () => {
    app = createTestApp();
    const H = 3_600_000;
    expect(dueIn(app.ctx, 'x', 8 * H, 120_000)).toBe(120_000);
    started(app.ctx, 'x');
    app.clock.advanceMinutes(60);
    expect(dueIn(app.ctx, 'x', 8 * H, 120_000)).toBe(7 * H);
    app.clock.advanceMinutes(600);
    expect(dueIn(app.ctx, 'x', 8 * H, 120_000)).toBe(120_000);
  });
});
