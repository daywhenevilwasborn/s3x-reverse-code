import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { lensData } from './lenses';

let app: TestApp;
afterEach(() => app?.close());

describe('the journal for the lenses', () => {
  it('folds the journal into parts, kinds and lead paths, in time order, with no names', () => {
    app = createTestApp({ now: '2026-11-28T12:00:00', modules: ['leads', 'journal'] });
    const id = Number(app.ctx.db.prepare("INSERT INTO leads (name, channel, contact, status, created_at, updated_at) VALUES ('Secret Shop', 'email', 'x@y.com', 'sent', '2026-11-28', '2026-11-28')").run().lastInsertRowid);
    app.ctx.db.prepare("INSERT INTO activity (at, module, kind, params, ref_id) VALUES ('2026-11-28T10:00:00.000Z', 'leads', 'lead.sent', '{}', ?)").run(id);
    app.ctx.db.prepare("INSERT INTO activity (at, module, kind, params, ref_id) VALUES ('2026-11-28T09:00:00.000Z', 'core', 'job.failed', '{}', NULL)").run();
    const d = lensData(app.ctx.db);
    const first = d.events[0]!;
    const sent = d.events.find((e) => d.kinds[e[2]] === 'lead.sent')!;
    expect(d.kinds[first[2]]).toBe('job.failed');
    expect(first[1]).toBe(4);
    expect(first[4]).toBe(1);
    expect(sent[0]).toBe(60);
    expect(sent[1]).toBe(0);
    expect(d.leads[sent[3]]).toEqual([0, 5, 2, 0]);
    expect(JSON.stringify(d)).not.toMatch(/Secret|x@y/);
  });
});
