import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '../services';
import { OWNER_BAD } from './owner-bad';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('an approved lesson is a rule, not a fresh «плохо» (13.12)', () => {
  it('does not stop the weekly task the lesson grew from, and is not counted as a new mistake', () => {
    app = createTestApp({ now: '2026-12-11T12:00:00', modules: ['agents'] });
    const svc = agentsService(app.ctx);
    const agent = svc.overview()[0]!;
    const title = 'Аудит кода REVERSE по шаблонам риска (еженедельно)';
    const task = svc.createTask(agent.id, title, '');
    const db = app.ctx.db;
    const id = Number(
      db
        .prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, status, created_at, kind, options, task_id) VALUES ('fp-1', ?, 'Урок', 'Указывай файл:строка у каждой находки', 'сорвалось', 'proposed', ?, 'lesson', '', ?)")
        .run(agent.id, '2026-12-11T12:00:00Z', task.id).lastInsertRowid,
    );
    svc.ownerDesk.proposalAct(id, true);
    // the lesson is one of the agent's corrections...
    expect((db.prepare("SELECT COUNT(*) AS n FROM agent_feedback WHERE verdict = 'bad' AND note = 'Указывай файл:строка у каждой находки'").get() as { n: number }).n).toBe(1);
    // ...but not the owner's «плохо»: the weekly task is made again
    app.clock.set('2026-12-17T12:00:00');
    const next = svc.createTask(agent.id, title, '');
    expect(next.id).not.toBe(task.id);
    expect((db.prepare(`SELECT COUNT(*) AS n FROM agent_feedback f WHERE ${OWNER_BAD('f')}`).get() as { n: number }).n).toBe(0);
    // a real «плохо» on a task still counts, and still stops its twin
    db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, ?, 'bad', 'не то', '2026-12-17T12:00:00Z')").run(agent.id, next.id);
    expect((db.prepare(`SELECT COUNT(*) AS n FROM agent_feedback f WHERE ${OWNER_BAD('f')}`).get() as { n: number }).n).toBe(1);
    expect(svc.createTask(agent.id, title, '').id).toBe(next.id);
  });
});
