import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { CLEAN_CASES, freezeCase, otherCases, trimCleanCases, wantsCleanCase } from './lesson-cases';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the regression set keeps clean runs as well as mistakes (22.12)', () => {
  it('wants a clean run while it has fewer than four or the newest is old; trims the oldest clean ones, never a mistake', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents'] });
    const db = app.ctx.db;
    const agent = (db.prepare("SELECT id FROM agents WHERE slug = 'market'").get() as { id: number }).id;
    const freeze = (taskId: number, what: string, at: string) => freezeCase(db, { taskId, agentId: agent, what, ask: `задача ${taskId}`, materials: '', pages: [], answer: '' }, at);
    expect(wantsCleanCase(db, agent, app.clock.now())).toBe(true);
    freeze(1, 'ссылки без источника: 1', '2026-12-10T00:00:00Z');
    for (let i = 0; i < CLEAN_CASES + 2; i += 1) {
      freeze(10 + i, '', `2026-12-2${i % 2}T0${i}:00:00Z`);
      trimCleanCases(db, agent);
    }
    const clean = db.prepare("SELECT task_id AS id FROM agent_lesson_cases WHERE agent_id = ? AND what = '' ORDER BY task_id").all(agent) as { id: number }[];
    expect(clean).toHaveLength(CLEAN_CASES);
    expect(db.prepare("SELECT 1 FROM agent_lesson_cases WHERE task_id = 1").get()).toBeDefined();
    // four fresh clean ones: no more until the newest is three days old
    expect(wantsCleanCase(db, agent, app.clock.now())).toBe(false);
    app.clock.advanceMinutes(4 * 24 * 60);
    expect(wantsCleanCase(db, agent, app.clock.now())).toBe(true);
    // a rule's other cases mix them, newest first
    expect(otherCases(db, agent, 1, 2).every((c) => c.taskId !== 1)).toBe(true);
  });
});
