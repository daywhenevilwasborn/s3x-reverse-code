import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { bidsContract } from '@modules/bids/contract';
import { leadsContract } from '@modules/leads/contract';
import { tasksContract } from '@modules/tasks/contract';
import { todayContract } from './contract';

let app: TestApp;
afterEach(() => app?.close());

describe('today', () => {
  it('collects what wants an answer today from the other modules', async () => {
    app = createTestApp({ now: '2026-10-24T10:00:00', modules: ['leads', 'templates', 'bids', 'tasks', 'gigs', 'today'] });
    const leads = app.client(leadsContract);
    const bids = app.client(bidsContract);
    const tasks = app.client(tasksContract);
    const today = app.client(todayContract);

    expect((await today.get()).followUps).toEqual([]);

    const due = await leads.create({ name: 'Zimo', channel: 'email', status: 'sent', nextFollowUpOn: '2026-10-24' });
    await leads.create({ name: 'Later', channel: 'email', status: 'sent', nextFollowUpOn: '2026-10-30' });
    const replied = await leads.create({ name: 'Baker', channel: 'email', status: 'replied' });
    await bids.create({ title: 'PDF generator', price: 1100, sentOn: '2026-10-20' });
    await bids.create({ title: 'Fresh offer', price: 500, sentOn: '2026-10-24' });
    await tasks.create({ title: 'Send the preview', dueOn: '2026-10-24' });
    await tasks.create({ title: 'Someday' });

    const data = await today.get();
    expect(data.date).toBe('2026-10-24');
    expect(data.followUps.map((f) => f.id)).toEqual([due.id]);
    expect(data.replies.map((r) => r.id)).toEqual([replied.id]);
    expect(data.silentBids.map((b) => b.title)).toEqual(['PDF generator']);
    expect(data.silentBids[0]?.waitingDays).toBe(4);
    expect(data.tasks.map((t) => t.title)).toEqual(['Send the preview']);
    expect(data.meters.find((m) => m.channel === 'email')).toEqual({ channel: 'email', sent: 0, limit: 10 });
  });

  it('works when some modules are switched off', async () => {
    app = createTestApp({ now: '2026-10-24T10:00:00', modules: ['today'] });
    const data = await app.client(todayContract).get();
    expect(data).toMatchObject({ followUps: [], silentBids: [], tasks: [], pending: 0 });
  });
});
