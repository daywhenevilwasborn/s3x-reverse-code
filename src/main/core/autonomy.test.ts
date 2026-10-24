import { afterEach, describe, expect, it } from 'vitest';
import { actionsContract } from '@shared/contracts/core';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { notesContract } from '@modules/notes/contract';
import { projectsContract } from '@modules/projects/contract';
import { settingsContract } from '@modules/settings/contract';
import { systemContract } from '@modules/system/contract';
import { tasksContract } from '@modules/tasks/contract';
import { loadDemoData } from '@modules/settings/main';

let app: TestApp;
afterEach(() => app?.close());

const setLevel = (level: number) => app.client(settingsContract).update({ section: 'reverse', patch: { autonomy: level } });
const eye = (kind: string, payload: unknown) => app.ctx.actions.propose({ kind, payload, source: 'assistant', note: 'test' });

describe('autonomy: the Eye does reversible internal things on its own, logs them, and never goes outside', () => {
  it('level 0: everything waits for a click', async () => {
    app = createTestApp();
    await setLevel(0);
    const action = eye('task.create', { title: 'Reply to Jonas' });
    expect(action.status).toBe('pending');
    expect(await app.client(tasksContract).counts()).toMatchObject({ all: 0 });
    expect(await app.client(actionsContract).journal()).toEqual([]);
  });

  it('level 1: drafts (a task, a note) happen and land in the journal; Undo removes them, once', async () => {
    app = createTestApp();
    await setLevel(1);
    const action = eye('task.create', { title: 'Reply to Jonas' });
    expect(action.status).toBe('done');
    expect(action.note).toContain('auto');
    expect((await app.client(tasksContract).counts()).all).toBe(1);
    eye('note.create', { title: 'Idea', body: 'x' });
    expect((await app.client(notesContract).list({})).total).toBe(1);
    const journal = await app.client(actionsContract).journal();
    expect(journal.map((e) => e.kind)).toEqual(['note.create', 'task.create']);
    expect(journal[1]).toMatchObject({ status: 'done', level: 1, actionId: action.id });

    const undone = await app.client(actionsContract).undo({ id: journal[1]!.id });
    expect(undone.status).toBe('undone');
    expect((await app.client(tasksContract).counts()).all).toBe(0);
    await expect(app.client(actionsContract).undo({ id: journal[1]!.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('a level lower than the kind needs keeps it pending (lead.create needs 2)', async () => {
    app = createTestApp();
    await setLevel(1);
    expect(eye('lead.create', { name: 'Studio X', channel: 'email' }).status).toBe('pending');
    await setLevel(2);
    expect(eye('lead.create', { name: 'Studio Y', channel: 'email' }).status).toBe('done');
    expect((await app.client(leadsContract).list({})).total).toBe(1);
  });

  it('outbound is never autonomous, even at the top level', async () => {
    app = createTestApp();
    await setLevel(4);
    app.ctx.secrets.set('discord.webhookUrl', 'https://discord.com/api/webhooks/1/test-only');
    const action = eye('discord.post', { content: '> signal 044' });
    expect(action.status).toBe('pending');
    expect(app.http.calls).toHaveLength(0);
    expect(await app.client(actionsContract).journal()).toEqual([]);
  });

  it('a change of lead status or the paid stage still needs a click; a note on a lead does not', async () => {
    app = createTestApp();
    loadDemoData(app.ctx);
    await setLevel(4);
    const leads = await app.client(leadsContract).list({ limit: 1 });
    const lead = leads.items[0]!;
    expect(eye('lead.update', { leadId: lead.id, status: 'won' }).status).toBe('pending');
    expect(eye('lead.update', { leadId: lead.id, appendNote: 'asked for a quote' }).status).toBe('done');
    expect((await app.client(leadsContract).get({ id: lead.id })).lead.notes).toContain('asked for a quote');
    const entry = (await app.client(actionsContract).journal())[0]!;
    await app.client(actionsContract).undo({ id: entry.id });
    expect((await app.client(leadsContract).get({ id: lead.id })).lead.notes).toBe(lead.notes);

    const project = (await app.client(projectsContract).list({})).find((p) => p.stage === 'design')!;
    expect(eye('project.stage', { projectId: project.id, stage: 'paid' }).status).toBe('pending');
    expect(eye('project.stage', { projectId: project.id, stage: 'build' }).status).toBe('done');
    await app.client(actionsContract).undo({ id: (await app.client(actionsContract).journal())[0]!.id });
    expect((await app.client(projectsContract).get({ id: project.id })).project.stage).toBe('design');
  });

  it('only the Eye is autonomous: proposals from the user or the system stay in the queue', async () => {
    app = createTestApp();
    await setLevel(4);
    expect(app.ctx.actions.propose({ kind: 'task.create', payload: { title: 'by hand' }, source: 'user' }).status).toBe('pending');
  });

  it('through the assistant: a question that makes the Eye propose a task runs it at level 2 and journals it', async () => {
    app = createTestApp();
    await setLevel(2);
    const answer = await app.client(systemContract).ask({ conversation: 'c-test-1', text: 'создай задачу: позвонить в типографию' });
    expect(answer.meta?.proposals).toHaveLength(1);
    expect((await app.client(tasksContract).counts()).all).toBe(1);
    expect(await app.client(actionsContract).journal()).toHaveLength(1);
  });

  it('a task completed by the Eye returns on Undo together with the removal of its spawned repeat', async () => {
    app = createTestApp();
    await setLevel(3);
    const tasks = app.client(tasksContract);
    const task = await tasks.create({ title: 'Weekly review', dueOn: '2026-10-15', repeat: 'weekly' });
    expect(eye('task.complete', { taskId: task.id }).status).toBe('done');
    expect((await tasks.list({ view: 'all' })).map((t) => t.id)).not.toContain(task.id);
    await app.client(actionsContract).undo({ id: (await app.client(actionsContract).journal())[0]!.id });
    const open = await tasks.list({ view: 'all' });
    expect(open.filter((t) => t.title === 'Weekly review')).toHaveLength(1);
    expect(open.find((t) => t.title === 'Weekly review')!.id).toBe(task.id);
  });
});
