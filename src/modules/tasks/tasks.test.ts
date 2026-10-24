import { afterEach, describe, expect, it } from 'vitest';
import { runReminderTick } from '@main/scheduler';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { projectsContract } from '@modules/projects/contract';
import { tasksContract } from './contract';

let app: TestApp;
afterEach(() => app?.close());

describe('tasks module', () => {
  it('quick-adds with natural language and resolves #project', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['projects', 'tasks'] });
    const project = await app.client(projectsContract).create({ title: 'Одностраничник для пекарни' });
    const task = await app.client(tasksContract).quickAdd({ text: 'Отправить макет завтра в 16:00 !1 #одностраничник' });
    expect(task).toMatchObject({
      title: 'Отправить макет',
      dueOn: '2026-10-16',
      dueTime: '16:00',
      priority: 1,
      projectId: project.id,
      projectTitle: 'Одностраничник для пекарни',
    });
  });

  it('works without the projects module (soft reference)', async () => {
    app = createTestApp({ modules: ['tasks'] });
    const task = await app.client(tasksContract).quickAdd({ text: 'Позвонить #пекарня' });
    expect(task).toMatchObject({ projectId: null, projectTitle: null, notes: '#пекарня' });
  });

  it('splits views and spawns the next occurrence of repeating tasks', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['tasks'] });
    const api = app.client(tasksContract);
    await api.create({ title: 'Просрочено', dueOn: '2026-10-10' });
    await api.create({ title: 'Позже', dueOn: '2026-10-20' });
    await api.create({ title: 'Без даты' });
    const daily = await api.create({ title: 'Разбор почты', dueOn: '2026-10-15', repeat: 'daily' });
    expect(await api.counts()).toEqual({ today: 2, upcoming: 1, all: 4, done: 0 });
    expect((await api.list({ view: 'today' })).map((t) => t.title)).toEqual(['Просрочено', 'Разбор почты']);

    const { task, next } = await api.complete({ id: daily.id });
    expect(task.status).toBe('done');
    expect(next).toMatchObject({ title: 'Разбор почты', dueOn: '2026-10-16', status: 'open', repeat: 'daily' });
    await expect(api.complete({ id: daily.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await api.list({ view: 'done' })).map((t) => t.id)).toEqual([daily.id]);
    await expect(api.update({ id: next!.id, patch: { dueOn: null, dueTime: '10:00' } })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('reminds at the due time and with a morning digest', async () => {
    app = createTestApp({ now: '2026-10-15T08:00:00', modules: ['tasks'] });
    const api = app.client(tasksContract);
    await api.create({ title: 'Созвон с Jonas', dueOn: '2026-10-15', dueTime: '11:30' });
    expect(runReminderTick(app.ctx)).toBe(0);
    app.clock.set('2026-10-15T09:05:00');
    expect(runReminderTick(app.ctx)).toBe(1);
    expect(app.notifier.shown[0]?.title).toBe('> задачи на сегодня');
    app.clock.set('2026-10-15T11:30:00');
    expect(runReminderTick(app.ctx)).toBe(1);
    expect(app.notifier.shown[1]).toMatchObject({ title: '> задача · 11:30', body: 'Созвон с Jonas' });
    expect(runReminderTick(app.ctx)).toBe(0);
  });
});
