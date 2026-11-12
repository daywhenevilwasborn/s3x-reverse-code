import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from '@modules/agents/contract';
import { altarContract } from './contract';
import { altarService } from './main';
import { altarFingerprint } from './service';

let app: TestApp;
afterEach(() => app?.close());

const product = { kind: 'product' as const, niche: 'budget planners', pipeline: 'gumroad', title: 'Monthly budget sheet', body: 'A Google Sheet that sorts spending by category.', price: 9, currency: 'USD' };

describe('altar', () => {
  it('takes work once, waits for a yes, and lets only the approved version go out', async () => {
    app = createTestApp({ now: '2026-11-11T10:00:00', modules: ['altar'] });
    const altar = app.client(altarContract);

    const a = await altar.submit(product);
    expect(a.status).toBe('waiting');
    expect(a.price).toBe(9);
    // the same work again is not a second item
    const again = await altar.submit({ ...product, body: '  A Google Sheet that sorts   spending by category. ' });
    expect(again.id).toBe(a.id);

    // not approved: cannot be marked as published
    await expect(altar.published({ id: a.id, url: 'https://example.com/p' })).rejects.toThrow();

    const yes = await altar.decide({ id: a.id, verdict: 'approve', note: '' });
    expect(yes.status).toBe('approved');
    expect((await altar.board()).toPublish.map((i) => i.id)).toEqual([a.id]);

    // the text changed after the yes: it waits for a new yes
    const changed = await altar.revise({ id: a.id, patch: { body: 'A new text the owner has not seen.' } });
    expect(changed.status).toBe('waiting');
    await expect(altar.published({ id: a.id, url: '' })).rejects.toThrow();

    await altar.decide({ id: a.id, verdict: 'approve', note: '' });
    const out = await altar.published({ id: a.id, url: 'https://example.com/p' });
    expect(out.status).toBe('published');
    expect(out.url).toBe('https://example.com/p');
    await expect(altar.decide({ id: a.id, verdict: 'reject', note: '' })).rejects.toThrow();
  });

  it('redo needs a remark; the board shows only what waits; stats count by niche', async () => {
    app = createTestApp({ now: '2026-11-11T10:00:00', modules: ['altar'] });
    const altar = app.client(altarContract);
    const a = await altar.submit(product);
    const b = await altar.submit({ ...product, kind: 'video', title: 'Budget sheet reel', niche: 'budget planners', pipeline: 'tiktok', price: null });
    const c = await altar.submit({ ...product, title: 'Barber price list', niche: 'barbers' });

    await expect(altar.decide({ id: a.id, verdict: 'redo', note: '' })).rejects.toThrow();
    expect((await altar.decide({ id: a.id, verdict: 'redo', note: 'shorter title' })).status).toBe('redo');
    await altar.decide({ id: c.id, verdict: 'reject', note: 'not now' });

    const board = await altar.board();
    expect(board.entries.map((e) => [e.source, e.id])).toEqual([['altar', b.id]]);
    expect(board.counts).toEqual({ altar: 1, letter: 0, proposal: 0, action: 0 });

    const stats = await altar.stats();
    expect(stats.find((s) => s.niche === 'budget planners' && s.pipeline === 'gumroad')).toMatchObject({ redo: 1, waiting: 0 });
    expect(stats.find((s) => s.niche === 'budget planners' && s.pipeline === 'tiktok')).toMatchObject({ waiting: 1 });
    expect(stats.find((s) => s.niche === 'barbers')).toMatchObject({ rejected: 1 });
  });

  it('fingerprint ignores spacing and case but not the price', () => {
    const base = { kind: 'product', title: 'A', body: 'Hello  world', files: [], price: 9 };
    expect(altarFingerprint(base)).toBe(altarFingerprint({ ...base, body: 'hello world ' }));
    expect(altarFingerprint(base)).not.toBe(altarFingerprint({ ...base, price: 12 }));
  });

  it('redo goes back to the agent that made the work, and the board gathers its ideas too', async () => {
    app = createTestApp({ now: '2026-11-11T10:00:00', modules: ['agents', 'altar'] });
    const agents = app.client(agentsContract);
    const altar = app.client(altarContract);
    const hunter = (await agents.overview()).find((a) => a.slug === 'hunter')!;
    const made = altarService(app.ctx).submit({ ...product, files: [] }, { agentId: hunter.id });
    expect((await altar.get({ id: made.id })).agentName).toBe(hunter.name);

    await altar.decide({ id: made.id, verdict: 'redo', note: 'make the title shorter' });
    const back = (await agents.tasks({ status: 'queued' })).find((t) => t.title.startsWith('Переделать: Monthly budget sheet'));
    expect(back?.brief).toContain('make the title shorter');

    app.ctx.db.prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at) VALUES ('fp1', ?, 'Idea', 'b', 'because', '2026-11-11T09:00:00Z')").run(hunter.id);
    const board = await altar.board();
    expect(board.counts.proposal).toBe(1);
    expect(board.entries.find((e) => e.source === 'proposal')).toMatchObject({ title: 'Idea', agent: hunter.name });
  });
});
