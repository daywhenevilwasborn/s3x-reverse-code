import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { ATTENTION, urgent } from './attention';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the attention budget', () => {
  it('lets what needs the owner through always', () => {
    expect(urgent({ title: 't', body: '', kind: 'system', tone: 'new' })).toBe(true);
    expect(urgent({ title: 't', body: '', kind: 'signals' })).toBe(true);
    expect(urgent({ title: 't', body: '', kind: 'deadlines' })).toBe(true);
    expect(urgent({ title: 't', body: '', kind: 'agents', tone: 'info' })).toBe(true);
    expect(urgent({ title: 't', body: '', kind: 'agents', tone: 'ok' })).toBe(false);
    expect(urgent({ title: 't', body: '' })).toBe(false);
  });

  it('shows the day\'s calm toasts, holds the rest into one summary, and starts again the next day', () => {
    app = createTestApp({ now: '2026-12-15T08:00:00Z' });
    const shown: string[] = [];
    app.ctx.notifier.tap!((n) => shown.push(n.title));
    for (let i = 0; i < ATTENTION.perDay + 3; i++) app.ctx.notifier.show({ title: `calm ${i}`, body: '', kind: 'agents', tone: 'ok' });
    app.ctx.notifier.show({ title: 'alarm', body: '', kind: 'system', tone: 'new' });
    // the budget, then one summary card for the first held one; the next two wait for the next summary
    expect(shown.slice(0, ATTENTION.perDay)).toEqual(Array.from({ length: ATTENTION.perDay }, (_, i) => `calm ${i}`));
    expect(shown.slice(ATTENTION.perDay)).toEqual(['Тихо отложено: 1', 'alarm']);
    const held = app.ctx.db.prepare("SELECT COUNT(*) AS n FROM activity WHERE kind = 'attention.held'").get() as { n: number };
    expect(held.n).toBe(3);
    app.clock.advanceDays(1);
    app.ctx.notifier.show({ title: 'tomorrow', body: '', kind: 'agents', tone: 'ok' });
    expect(shown.at(-1)).toBe('tomorrow');
  });

  it('is off with its switch', () => {
    app = createTestApp();
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, attention: false } });
    const shown: string[] = [];
    app.ctx.notifier.tap!((n) => shown.push(n.title));
    for (let i = 0; i < ATTENTION.perDay + 5; i++) app.ctx.notifier.show({ title: `calm ${i}`, body: '' });
    expect(shown).toHaveLength(ATTENTION.perDay + 5);
  });
});
