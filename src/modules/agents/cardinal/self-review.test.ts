import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { selfReview } from './self-review';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the week’s self-improvement review (22.12)', () => {
  it('says what changed in each layer of the scaffolding and which parts of the map moved a week apart', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const agent = (db.prepare("SELECT id FROM agents WHERE slug = 'market'").get() as { id: number }).id;
    db.prepare("INSERT INTO habitat_rules (agent_id, text, why, status, source, trial_from, created_at, updated_at, decided_at) VALUES (?, 'Правило', '', 'proven', 'keys', ?, ?, ?, ?)").run(agent, '2026-12-18', '2026-12-18T00:00:00Z', '2026-12-21T00:00:00Z', '2026-12-21T00:00:00Z');
    db.prepare("INSERT INTO agent_memory (agent_id, lines, sources, updated_at) VALUES (?, '[]', 3, '2026-12-22T03:00:00Z')").run(agent);
    const snap = db.prepare('INSERT INTO cardinal_area_days (day, area, value, deficit) VALUES (?, ?, ?, ?)');
    snap.run('2026-12-15', 'memory', '0/5', 1);
    snap.run('2026-12-22', 'memory', '3/5', 0.4);
    snap.run('2026-12-15', 'office', 'x', 0.2);
    snap.run('2026-12-22', 'office', 'y', 0.5);
    snap.run('2026-12-15', 'stability', 'x', 0);
    snap.run('2026-12-22', 'stability', 'y', 0.05);
    db.prepare("INSERT INTO decision_journal (at, action_id, kind, module, title, message, level, undo, status) VALUES (?, 'x', 'mech.quest.close', 'agents', 't', 'm', 4, '{}', 'done')").run('2026-12-21T00:00:00Z');
    const r = selfReview(db, app.clock.now());
    expect(r.layers.prompts).toBe('правил на пробу 1, закреплено 1');
    expect(r.layers.memory).toBe('сведена память 1 агента');
    expect(r.layers.code).toBe('механики решили сами 1');
    expect(r.better).toEqual(['Память (дефицит 100 % → 40 %)']);
    expect(r.worse).toEqual(['Офис (дефицит 20 % → 50 %)']);
    expect(r.lines.at(-1)).toBe('карта за неделю: лучше — Память (дефицит 100 % → 40 %); хуже — Офис (дефицит 20 % → 50 %); без заметных перемен 1');
  });
});
