import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from '@modules/agents/contract';
import { directionUse } from './directions';

let app: TestApp;
afterEach(() => app?.close());

describe('directions: cost next to result', () => {
  it('counts engine answers, minutes and letters per line of work', async () => {
    app = createTestApp({ now: '2026-11-03T18:00:00Z', modules: ['agents', 'leads', 'bids', 'money'] });
    const api = app.client(agentsContract);
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Письма США', brief: '' });
    const db = app.ctx.db;
    const ev = db.prepare('INSERT INTO agent_events (task_id, agent_id, peer_id, kind, text, created_at) VALUES (?, ?, NULL, ?, ?, ?)');
    ev.run(task.id, letters.id, 'start', 'старт', '2026-11-03T10:00:00.000Z');
    ev.run(task.id, letters.id, 'engine', 'Groq · 20b (openai/gpt-oss-20b): ответ, 6000 ток.', '2026-11-03T10:01:00.000Z');
    ev.run(task.id, letters.id, 'engine', 'Groq · qwen (qwen): ответ, 4000 ток.', '2026-11-03T10:03:00.000Z');
    ev.run(task.id, letters.id, 'result', 'готово', '2026-11-03T10:10:00.000Z');
    // an old event is outside the window
    ev.run(task.id, letters.id, 'engine', 'X: ответ, 99999 ток.', '2026-09-01T10:00:00.000Z');

    const lead = db.prepare("INSERT INTO leads (name, channel, contact, status, created_at, updated_at) VALUES ('Cafe', 'email', 'a@b.c', 'replied', ?, ?)").run('2026-11-01', '2026-11-01').lastInsertRowid;
    const lead2 = db.prepare("INSERT INTO leads (name, channel, contact, status, created_at, updated_at) VALUES ('Bar', 'email', 'b@b.c', 'sent', ?, ?)").run('2026-11-01', '2026-11-01').lastInsertRowid;
    const out = db.prepare("INSERT INTO agent_outbox (region, lead_id, task_id, to_addr, subject, body, status, issues, error, created_at, sent_at) VALUES ('us', ?, ?, 'x', 's', 'b', 'sent', '[]', '', ?, ?)");
    out.run(lead, task.id, '2026-11-03', '2026-11-03T14:00:00.000Z');
    out.run(lead2, task.id, '2026-11-03', '2026-11-03T14:10:00.000Z');

    const rows = directionUse(db, '2026-10-04T18:00:00.000Z');
    const us = rows.find((r) => r.key === 'us')!;
    expect(us).toMatchObject({ req: 2, tokens: 10000, minutes: 10, tasks: 1, perResult: 10000 });
    expect(us.results).toEqual([
      { label: 'писем ушло', value: 2 },
      { label: 'ответов', value: 1 },
      { label: 'заказов', value: 0 },
    ]);
    expect(rows.find((r) => r.key === 'useme')!.perResult).toBeNull();
    expect(rows.at(-1)!.key).toBe('office');
  });
});
