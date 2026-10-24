import { afterEach, describe, expect, it } from 'vitest';
import { actionsContract } from '@shared/contracts/core';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { settingsContract } from '@modules/settings/contract';
import { signalsContract } from './contract';

let app: TestApp;
afterEach(() => app?.close());

describe('numbered signal log', () => {
  it('numbers entries 001…, rotates the model and keeps the sign in step', async () => {
    app = createTestApp();
    const api = app.client(signalsContract);
    const first = await api.logCreate({ platform: 'telegram', text: '> signal. stable.' });
    expect(first.number).toBe(1);
    expect(first.sign).toBe({ Llivel: '♠', Ossorio: '⚜', Qennora: '⟡', Tenellia: '○' }[first.model]);
    const second = await api.logCreate({ platform: 'telegram' });
    expect(second.number).toBe(2);
    expect(second.model).not.toBe(first.model);
    expect(second.issues).toEqual([]);
  });

  it('flags the same model twice in a row in one thread, and a wrong sign; other threads are independent', async () => {
    app = createTestApp();
    const api = app.client(signalsContract);
    await api.logCreate({ platform: 'telegram', model: 'Llivel' });
    const dup = await api.logCreate({ platform: 'telegram', model: 'Llivel' });
    expect(dup.issues.map((i) => i.rule)).toEqual(['repeat']);
    const other = await api.logCreate({ platform: 'discord', model: 'Llivel' });
    expect(other.issues).toEqual([]);
    const wrong = await api.logCreate({ platform: 'discord', model: 'Ossorio', sign: '♠' });
    expect(wrong.issues.map((i) => i.rule)).toEqual(['sign']);
    const verdict = await api.logLint({ platform: 'telegram', thread: '', model: 'Llivel', sign: '♠' });
    expect(verdict.map((i) => i.rule)).toEqual(['repeat']);
  });

  it('update follows a changed model with its sign; remove deletes', async () => {
    app = createTestApp();
    const api = app.client(signalsContract);
    const e = await api.logCreate({ platform: 'telegram', model: 'Llivel' });
    const u = await api.logUpdate({ id: e.id, patch: { model: 'Qennora', text: 'x' } });
    expect(u).toMatchObject({ model: 'Qennora', sign: '⟡', text: 'x' });
    await api.logRemove({ id: e.id });
    expect(await api.logList()).toEqual([]);
  });

  it('signal.draft from the Eye: waits at level 0, goes through (with Undo) at level 1, never posts', async () => {
    app = createTestApp();
    const settings = app.client(settingsContract);
    await settings.update({ section: 'reverse', patch: { autonomy: 0 } });
    const pending = app.ctx.actions.propose({ kind: 'signal.draft', payload: { platform: 'telegram', text: '> signal. stable.' }, source: 'assistant' });
    expect(pending.status).toBe('pending');
    expect(await app.client(signalsContract).logList()).toEqual([]);

    await settings.update({ section: 'reverse', patch: { autonomy: 1 } });
    const done = app.ctx.actions.propose({ kind: 'signal.draft', payload: { platform: 'telegram', text: '> signal. stable.' }, source: 'assistant' });
    expect(done.status).toBe('done');
    const log = await app.client(signalsContract).logList();
    expect(log).toHaveLength(1);
    expect(log[0]?.status).toBe('draft');
    const [entry] = await app.client(actionsContract).journal();
    await app.client(actionsContract).undo({ id: entry!.id });
    expect(await app.client(signalsContract).logList()).toEqual([]);
  });
});
