import { afterEach, describe, expect, it } from 'vitest';
import { actionsContract } from '@shared/contracts/core';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { settingsContract } from '@modules/settings/contract';
import { agentsService } from '../services';
import { trustLadder, trustLevel, trustOf } from './trust';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const NOW = '2026-12-13T07:30:00Z';

// done = work taken further (code applied it with an effect); silent = finished with nobody downstream to say
const work = (a: TestApp, agentId: number, n: number, status: 'done' | 'failed' | 'silent' = 'done'): void => {
  const svc = agentsService(a.ctx);
  for (let i = 0; i < n; i += 1) {
    const t = svc.createTask(agentId, `Задача ${status} ${i}`, '');
    const result = status === 'done' ? 'Готово: сводка дня\n\n**Что сделал код:**\n- в архив: 1' : status === 'silent' ? 'Готово: сводка дня с цифрами' : 'ошибка движка';
    a.ctx.db.prepare('UPDATE agent_tasks SET status = ?, result = ?, engine_slot = 1, updated_at = ? WHERE id = ?').run(status === 'silent' ? 'done' : status, result, a.clock.now().toISOString(), t.id);
    a.clock.advanceMinutes(1);
  }
};

describe('the trust ladder: autonomy earned by clean work, lost at the first mistake (13.12)', () => {
  it('counts clean tasks back to the last failure and names the step', () => {
    app = createTestApp({ now: NOW, modules: ['agents'] });
    const id = agentsService(app.ctx).overview().find((x) => x.slug === 'market')!.id;
    work(app, id, 5);
    work(app, id, 1, 'failed');
    work(app, id, 12);
    expect(trustOf(app.ctx.db, id)).toMatchObject({ streak: 12, level: 1, next: 18 });
    expect(trustOf(app.ctx.db, id).broke).toMatch(/сорвалась/);
    const row = trustLadder(app.ctx.db, app.clock.now(), 2).find((r) => r.streak === 12)!;
    expect(row).toMatchObject({ level: 1, effective: 1, title: 'черновики сам' });
  });

  it('a task nobody downstream can speak for neither climbs nor breaks: the ladder grows on evidence (22.12)', () => {
    app = createTestApp({ now: NOW, modules: ['agents'] });
    const id = agentsService(app.ctx).overview().find((x) => x.slug === 'market')!.id;
    work(app, id, 30, 'silent');
    expect(trustOf(app.ctx.db, id)).toMatchObject({ streak: 0, level: 0 });
    work(app, id, 4);
    work(app, id, 5, 'silent');
    work(app, id, 6);
    expect(trustOf(app.ctx.db, id)).toMatchObject({ streak: 10, level: 1 });
  });

  it('an office agent’s proposal waits until it earned the level; the owner’s level stays the ceiling', async () => {
    app = createTestApp({ now: NOW, modules: ['agents', 'tasks', 'notes', 'settings'] });
    await app.client(settingsContract).update({ section: 'reverse', patch: { autonomy: 2 } });
    const id = agentsService(app.ctx).overview().find((x) => x.slug === 'market')!.id;
    // no record yet: the draft waits for a click, though the owner's level would allow it
    expect(app.ctx.actions.propose({ kind: 'task.create', payload: { title: 'A' }, source: 'assistant', agentId: id }).status).toBe('pending');
    // the Eye (no office agent) keeps the owner's level as before
    expect(app.ctx.actions.propose({ kind: 'task.create', payload: { title: 'B' }, source: 'assistant' }).status).toBe('done');
    work(app, id, 10);
    expect(app.ctx.actions.propose({ kind: 'task.create', payload: { title: 'C' }, source: 'assistant', agentId: id }).status).toBe('done');
    // the owner's ceiling: at level 0 nothing happens by itself, whatever the agent earned
    await app.client(settingsContract).update({ section: 'reverse', patch: { autonomy: 0 } });
    expect(app.ctx.actions.propose({ kind: 'task.create', payload: { title: 'D' }, source: 'assistant', agentId: id }).status).toBe('pending');
  });

  it('the owner’s words a terminal passes on wait for his click from an agent at any level (23.12)', () => {
    app = createTestApp({ now: NOW, modules: ['agents', 'habitat'] });
    const id = agentsService(app.ctx).overview().find((x) => x.slug === 'market')!.id;
    work(app, id, 100);
    expect(trustLevel(app.ctx.db, id, 'task.create', app.clock.now())).toBe(4);
    for (const kind of ['habitat.rule_drop', 'habitat.rule_text', 'agents.engine_model', 'agents.engine_trial', 'archive.quest_decide', 'archive.quest_done', 'archive.settle', 'system.selfdev']) {
      // the name must be a real action: a renamed one would slip out of the list
      expect(app.ctx.actions.definition(kind), kind).toBeDefined();
      expect(trustLevel(app.ctx.db, id, kind, app.clock.now()), kind).toBe(0);
    }
  });

  it('a rejection or an Undo takes the trust away at once, for that kind for two weeks', async () => {
    app = createTestApp({ now: NOW, modules: ['agents', 'tasks', 'notes', 'settings'] });
    await app.client(settingsContract).update({ section: 'reverse', patch: { autonomy: 2 } });
    const id = agentsService(app.ctx).overview().find((x) => x.slug === 'market')!.id;
    work(app, id, 10);
    const done = app.ctx.actions.propose({ kind: 'note.create', payload: { title: 'Idea', body: 'x' }, source: 'assistant', agentId: id });
    expect(done.status).toBe('done');
    const entry = (await app.client(actionsContract).journal()).find((e) => e.actionId === done.id)!;
    await app.client(actionsContract).undo({ id: entry.id });
    expect(trustLevel(app.ctx.db, id, 'note.create', app.clock.now())).toBe(0);
    expect(trustOf(app.ctx.db, id)).toMatchObject({ streak: 0, level: 0 });
    expect(trustOf(app.ctx.db, id).broke).toMatch(/отменил/);
    // ten clean tasks later the ladder is back, but not for the kind it broke on (two weeks)
    app.clock.advanceMinutes(1);
    work(app, id, 10);
    expect(trustLevel(app.ctx.db, id, 'task.create', app.clock.now())).toBe(1);
    expect(trustLevel(app.ctx.db, id, 'note.create', app.clock.now())).toBe(0);
    app.clock.advanceDays(15);
    expect(trustLevel(app.ctx.db, id, 'note.create', app.clock.now())).toBe(1);
    // a rejected proposal is a break too
    await app.client(settingsContract).update({ section: 'reverse', patch: { autonomy: 0 } });
    const waiting = app.ctx.actions.propose({ kind: 'task.create', payload: { title: 'E' }, source: 'assistant', agentId: id });
    await app.client(actionsContract).reject({ id: waiting.id });
    expect(trustOf(app.ctx.db, id).broke).toMatch(/отклонил/);
    expect(trustOf(app.ctx.db, id).streak).toBe(0);
  });
});
