import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { bidsContract } from '@modules/bids/contract';
import { leadsContract } from '@modules/leads/contract';
import { tasksContract } from '@modules/tasks/contract';
import { settingsContract } from '@modules/settings/contract';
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

  it('puts what waits for his decision first, and does not promise letters while the mail rests (27.12)', async () => {
    app = createTestApp({ now: '2026-12-27T10:00:00Z', modules: ['leads', 'templates', 'agents', 'altar', 'settings', 'today'] });
    const leads = app.client(leadsContract);
    for (const n of ['Zimo', 'Baker']) await leads.create({ name: n, channel: 'email', contact: `${n}@x.com`, status: 'queued' });
    await leads.create({ name: 'Insta', channel: 'instagram', status: 'queued' });
    app.ctx.db.prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at) VALUES ('f', 1, 'Решить судьбу', '', '', '2026-12-26T10:00:00Z')").run();
    const today = app.client(todayContract);
    const rest = await today.get();
    expect(rest.contactable).toBe(1);
    expect(rest.mailRestsTill?.slice(0, 10)).toBe('2027-01-04');
    expect(rest.altar).toMatchObject({ total: 1, top: [{ title: 'Решить судьбу' }] });
    await app.client(settingsContract).update({ section: 'reverse', patch: { mechanics: { holidays: false } } });
    expect(await today.get()).toMatchObject({ contactable: 3, mailRestsTill: null });
  });

  it('works when some modules are switched off', async () => {
    app = createTestApp({ now: '2026-10-24T10:00:00', modules: ['today'] });
    const data = await app.client(todayContract).get();
    expect(data).toMatchObject({ followUps: [], silentBids: [], tasks: [], pending: 0 });
  });
});
