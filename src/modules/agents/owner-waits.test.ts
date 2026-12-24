import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from './contract';
import { agentsService } from './services';
import { awaySections } from './away';

let app: TestApp;
afterEach(() => app?.close());

describe('what waits for the owner (23.12)', () => {
  it('a letters task whose letters are approved and queued in a self-sending mailbox does not wait for him', async () => {
    app = createTestApp({ now: '2026-12-23T10:00:00', modules: ['agents', 'leads', 'templates'] });
    const api = app.client(agentsContract);
    const db = app.ctx.db;
    const svc = agentsService(app.ctx);
    const writer = (await api.overview()).find((a) => a.slug === 'letters')!;
    await api.mailboxes(); // the mailbox rows are made on the first look
    db.prepare("UPDATE agent_mailboxes SET enabled = 1, auto = 1, verified_at = '2026-12-01T00:00:00Z' WHERE id = 'us'").run();
    const lead = (name: string): number =>
      Number(db.prepare("INSERT INTO leads (name, channel, contact, city, language, status, search_text, created_at, updated_at) VALUES (?, 'email', ?, 'Austin, TX', 'en', 'queued', '', '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z')").run(name, `${name}@x.test`).lastInsertRowid);
    const letter = (task: number, status: string, mailbox = 'us') =>
      db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, task_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', ?, ?, ?, 'a@x.test', 's', 'b', ?, '', '2026-12-22T10:00:00Z')").run(mailbox, lead(`l${task}${status}`), task, status);

    const queued = (await api.taskCreate({ agentId: writer.id, title: 'Письма США', brief: '' })).id;
    svc.setTaskState(queued, 'waiting', 'drafts');
    letter(queued, 'ready');
    letter(queued, 'sent');
    const held = (await api.taskCreate({ agentId: writer.id, title: 'Письма США', brief: '' })).id;
    svc.setTaskState(held, 'waiting', 'drafts');
    letter(held, 'ready');
    letter(held, 'held');

    const info = (await api.overview()).find((a) => a.slug === 'letters')!;
    expect(info.waiting).toBe(2);
    expect(info.waitingOwner).toBe(1);

    // a mailbox that does not send by itself: one switch for all its letters, not one «yes» per task
    const yes = async () => (await api.galaxy()).totals.waitingYes;
    const before = await yes();
    db.prepare("UPDATE agent_mailboxes SET auto = 0 WHERE id = 'us'").run();
    expect((await api.overview()).find((a) => a.slug === 'letters')!.waitingOwner).toBe(1);
    expect(await yes()).toBe(before + 1);
    expect((await api.mailboxes()).find((b) => b.id === 'us')!.standing).toBe(2);
    expect(awaySections(db, '2026-12-21T00:00:00Z', []).find((s) => s.key === 'letters')!.title).toBe('письма: ушло 0 · стоят, автоотправка выключена: 2 · ждут «отпустить»: 1');
    db.prepare("UPDATE agent_mailboxes SET auto = 1 WHERE id = 'us'").run();

    const letters = awaySections(db, '2026-12-21T00:00:00Z', []).find((s) => s.key === 'letters')!;
    expect(letters.title).toBe('письма: ушло 0 · в очереди 2 · ждут «отпустить»: 1');
  });
});
