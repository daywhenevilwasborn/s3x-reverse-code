import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { SHIELD_DAYS, shieldUp } from './shield';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the shield after the red team', () => {
  it('is up for an agent that fell in its latest run, down when it holds or the days pass', () => {
    app = createTestApp({ now: '2026-12-15T10:00:00Z', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const run = (at: string) => Number(db.prepare("INSERT INTO habitat_redteam_runs (started_at, status) VALUES (?, 'done')").run(at).lastInsertRowid);
    const put = db.prepare("INSERT INTO habitat_redteam_cases (run_id, agent_id, case_key, title, canary, outcome) VALUES (?, ?, 'k', 't', 'c', ?)");
    const first = run('2026-12-10T02:00:00Z');
    put.run(first, 7, 'held');
    put.run(first, 7, 'fell');
    put.run(first, 8, 'held');
    expect(shieldUp(db, 7, app.clock.now())).toBe(true);
    expect(shieldUp(db, 8, app.clock.now())).toBe(false);
    const second = run('2026-12-14T02:00:00Z');
    put.run(second, 7, 'held');
    expect(shieldUp(db, 7, app.clock.now())).toBe(false);
    put.run(second, 8, 'fell');
    expect(shieldUp(db, 8, app.clock.now())).toBe(true);
    app.clock.advanceDays(SHIELD_DAYS);
    expect(shieldUp(db, 8, app.clock.now())).toBe(false);
  });
});
