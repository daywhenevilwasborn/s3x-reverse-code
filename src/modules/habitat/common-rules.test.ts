import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { commonCandidates } from './night';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('shared and personal memory', () => {
  it('names a proven rule learned by two agents as a candidate for the common rules', () => {
    app = createTestApp({ now: '2026-12-15T10:00:00Z', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const [a, b] = (db.prepare('SELECT id FROM agents ORDER BY id LIMIT 2').all() as { id: number }[]).map((r) => r.id);
    const put = db.prepare("INSERT INTO habitat_rules (agent_id, text, status, trial_from, created_at, updated_at) VALUES (?, ?, ?, '2026-12-01', '2026-12-01', '2026-12-01')");
    put.run(a, 'Проверять адрес сайта перед поиском', 'proven');
    put.run(b, 'Проверять адрес сайта перед поиском.', 'proven');
    put.run(a, 'Писать коротко и по делу', 'proven');
    put.run(b, 'Писать коротко и по делу', 'trial');
    expect(commonCandidates(db)).toEqual([{ text: 'Проверять адрес сайта перед поиском', agents: 2 }]);
  });
});
