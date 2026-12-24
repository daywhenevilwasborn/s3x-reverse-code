import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from './contract';
import { agentsService } from './services';

let app: TestApp;
afterEach(() => app?.close());

// Sunday 13.12.2026, 10:00: the weekly jobs (script writer, memory, janitor…) are due
const SUNDAY = '2026-12-13T10:00:00';

async function office(now = SUNDAY) {
  app = createTestApp({ now, modules: ['agents'] });
  const api = app.client(agentsContract);
  const svc = agentsService(app.ctx);
  const all = await api.overview();
  const bySlug = (slug: string) => all.find((a) => a.slug === slug)!;
  const waiting = (slug: string, title: string, at: string) => {
    const t = svc.createTask(bySlug(slug).id, title, '');
    svc.setTaskState(t.id, 'waiting', 'Три идеи: …');
    app.ctx.db.prepare('UPDATE agent_tasks SET created_at = ?, updated_at = ? WHERE id = ?').run(at, at, t.id);
    return t.id;
  };
  return { api, svc, bySlug, waiting };
}

describe('the office does not produce what nobody looks at (11.12, plan 04 «выход закрыт — вход закрыт»)', () => {
  it('a weekly job whose last result still waits for the owner makes no new one, and says why once', async () => {
    const { api, svc, waiting } = await office();
    const last = waiting('scriptwriter', 'Идеи постов на неделю (еженедельно)', '2026-12-06T14:56:00Z');
    await api.autorunSet({ on: true });
    svc.officeDay.dailyRoutines();
    const ideas = svc.tasks().filter((t) => t.title.startsWith('Идеи постов на неделю'));
    expect(ideas.map((t) => t.id)).toEqual([last]);
    expect(svc.ownerDesk.decisions().map((d) => d.reason).join('\n')).toContain(`не ставлю, прошлый результат ещё ждёт тебя: Сценарист (#${last})`);
    // the other weekly jobs of the Sunday are made as before
    expect(svc.tasks().some((t) => t.title.startsWith('Память за неделю'))).toBe(true);
  });

  it('once the owner looked at it, the job writes again the next week', async () => {
    const { api, svc, waiting } = await office();
    const last = waiting('scriptwriter', 'Идеи постов на неделю (еженедельно)', '2026-12-06T14:56:00Z');
    svc.setTask(last, 'done');
    await api.autorunSet({ on: true });
    svc.officeDay.dailyRoutines();
    expect(svc.tasks().filter((t) => t.title.startsWith('Идеи постов на неделю') && t.status === 'queued')).toHaveLength(1);
  });

  it('of one job only the newest result waits; a one-off waits two weeks at most; letter writers are left to the outbox', async () => {
    const { svc, waiting } = await office();
    const weeks = ['2026-11-15T05:00:00Z', '2026-11-22T06:00:00Z', '2026-11-29T05:00:00Z', '2026-12-06T14:56:00Z'].map((at) => waiting('scriptwriter', 'Идеи постов на неделю (еженедельно)', at));
    const oldOne = waiting('scriptwriter', 'Тест нового раннера: три хука', '2026-11-02T01:02:00Z');
    const freshOne = waiting('scriptwriter', 'Три идеи постов о цене лендинга', '2026-12-08T10:00:00Z');
    const letters = waiting('letters', 'Письма следующим лидам США', '2026-11-20T10:00:00Z');
    expect(svc.officeDay.settleUnseen(new Date(`${SUNDAY}Z`))).toBe(4);
    const state = (id: number) => svc.task(id);
    expect(weeks.slice(0, 3).map((id) => state(id).status)).toEqual(['done', 'done', 'done']);
    expect(state(weeks[0]!).log).toContain(`ту же работу сделала более свежая #${weeks[3]}`);
    expect(state(weeks[3]!).status).toBe('waiting');
    expect(state(oldOne).status).toBe('done');
    expect(state(oldOne).log).toContain('закрыта за давностью');
    expect(state(freshOne).status).toBe('waiting');
    expect(state(letters).status).toBe('waiting');
    expect(svc.officeDay.settleUnseen(new Date(`${SUNDAY}Z`))).toBe(0);
  });
});
