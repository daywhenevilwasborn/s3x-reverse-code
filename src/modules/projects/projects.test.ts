import { afterEach, describe, expect, it } from 'vitest';
import { runReminderTick } from '@main/scheduler';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { runTool } from '@main/testing/tools';
import { projectsContract } from './contract';

let app: TestApp;
afterEach(() => app?.close());

describe('projects module', () => {
  it('keeps a timeline of stage, payment and deadline changes', async () => {
    app = createTestApp({ modules: ['projects'] });
    const api = app.client(projectsContract);
    const client = await api.saveClient({ name: 'Piekarnia Zakwas', email: 'marta@zakwas.example' });
    const project = await api.create({ title: 'Одностраничник', clientId: client.id, price: 2400.5, currency: 'pln', deadline: '2026-10-20' });
    expect(project).toMatchObject({ stage: 'brief', price: 2400.5, currency: 'PLN', clientName: 'Piekarnia Zakwas', paymentStatus: 'unpaid' });

    await api.update({ id: project.id, patch: { stage: 'design', deadline: '2026-10-22' } });
    const paid = await api.update({ id: project.id, patch: { stage: 'paid' } });
    expect(paid.paymentStatus).toBe('paid');
    const note = await api.addNote({ id: project.id, text: 'Клиент прислал фото витрины' });

    const { events } = await api.get({ id: project.id });
    expect(events.map((e) => e.kind).sort()).toEqual(['created', 'deadline', 'note', 'payment', 'stage', 'stage']);
    expect(events.find((e) => e.kind === 'deadline')?.params).toEqual({ from: '2026-10-20', to: '2026-10-22' });
    await api.removeEvent({ id: note.id });
    await expect(api.removeEvent({ id: events.find((e) => e.kind === 'created')!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await api.options()).toEqual([]);
    expect((await api.clients())[0]?.projectCount).toBe(1);
  });

  it('validates money, currency, links and client references', async () => {
    app = createTestApp({ modules: ['projects'] });
    const api = app.client(projectsContract);
    await expect(api.create({ title: 'X', price: 10.555 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(api.create({ title: 'X', currency: 'zł' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(api.create({ title: 'X', links: [{ label: 'x', url: 'file:///etc/passwd' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(api.create({ title: 'X', clientId: 999 })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('warns about deadlines ahead, on the day and when overdue — once each', async () => {
    app = createTestApp({ now: '2026-10-14T10:00:00', modules: ['projects'] });
    const api = app.client(projectsContract);
    await api.create({ title: 'Landing page', deadline: '2026-10-15', stage: 'review' });
    await api.create({ title: 'Уже сдан', deadline: '2026-10-15', stage: 'delivered' });
    expect(runReminderTick(app.ctx)).toBe(1);
    expect(app.notifier.shown[0]?.title).toBe('> дедлайн завтра');
    expect(runReminderTick(app.ctx)).toBe(0);
    app.clock.set('2026-10-15T08:00:00');
    expect(runReminderTick(app.ctx)).toBe(1);
    expect(app.notifier.shown[1]?.title).toBe('> дедлайн сегодня');
    app.clock.set('2026-10-16T08:00:00');
    expect(runReminderTick(app.ctx)).toBe(1);
    expect(app.notifier.shown[2]?.title).toBe('> дедлайн прошёл');
  });

  it('exposes read-only tools with record ids', async () => {
    app = createTestApp({ modules: ['projects'] });
    const api = app.client(projectsContract);
    const project = await api.create({ title: 'Партия футболок', kind: 'order', price: 4200 });
    const result = runTool(app.ctx, 'get_project', { id: project.id }) as { found: boolean; project: { id: number; price: number } };
    expect(result.found).toBe(true);
    expect(result.project).toMatchObject({ id: project.id, price: 4200 });
    expect(runTool(app.ctx, 'get_project', { id: 999 })).toEqual({ found: false, id: 999 });
  });

  it('adds up what was earned per currency and per month, and what is still waiting', async () => {
    app = createTestApp({ modules: ['projects'], now: '2026-10-18T10:00:00' });
    const api = app.client(projectsContract);
    expect(await api.income()).toEqual({ totals: [], months: [], recent: [] });

    const a = await api.create({ title: 'Landing', price: 900, currency: 'usd' });
    await api.update({ id: a.id, patch: { stage: 'paid' } });
    const b = await api.create({ title: 'Site', price: 2500, currency: 'usd' });
    await api.update({ id: b.id, patch: { stage: 'delivered' } });
    await api.create({ title: 'Effect', price: 350, currency: 'usd' });
    const c = await api.create({ title: 'Strona', price: 1500, currency: 'pln' });
    await api.update({ id: c.id, patch: { stage: 'paid' } });
    await api.create({ title: 'No price yet' });

    const income = await api.income();
    expect(income.totals).toEqual([
      { currency: 'PLN', paid: 1500, waiting: 0, inWork: 0, count: 1 },
      { currency: 'USD', paid: 900, waiting: 2500, inWork: 350, count: 1 },
    ].sort((x, y) => y.paid - x.paid));
    expect(income.months).toEqual([
      { month: '2026-10', currency: 'PLN', paid: 1500, count: 1 },
      { month: '2026-10', currency: 'USD', paid: 900, count: 1 },
    ]);
    expect(income.recent.map((r) => r.title).sort()).toEqual(['Landing', 'Strona']);
  });
});
