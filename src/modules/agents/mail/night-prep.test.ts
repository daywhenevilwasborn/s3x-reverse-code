import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsService } from '@modules/leads/api';
import { outboxService } from '../services';
import { nightPrep } from './night-prep';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

function seed(a: TestApp, body: string): number {
  const db = a.ctx.db;
  const lead = Number(
    db
      .prepare(
        "INSERT INTO leads (name, channel, url, contact, niche, city, language, status, notes, search_text, created_at, updated_at) VALUES ('Made Up Barber', 'email', 'https://madeupbarber.example', 'hi@madeupbarber.example', 'barbershop', 'Austin, TX', 'en', 'queued', '', '', '2026-12-01', '2026-12-01')",
      )
      .run().lastInsertRowid,
  );
  return Number(
    db
      .prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, error, created_at) VALUES ('us', 'us', ?, 'hi@madeupbarber.example', 's', ?, 'ready', '', '', '2026-12-14T10:00:00Z')")
      .run(lead, body).lastInsertRowid,
  );
}

const PAGE = '<html><head><meta name="viewport" content="width=device-width"></head><body><h1>Made Up Barber</h1><a href="/book">Book now</a> <a href="tel:+15125550100">Call</a> © 2026</body></html>';

describe('the night prepares the day', () => {
  it('holds at night a letter whose fact no longer holds, once a night, and the undo puts it back', async () => {
    app = createTestApp({ now: '2026-12-15T02:30:00Z', modules: ['agents', 'leads'] });
    app.http.handler = () => new Response(PAGE, { status: 200, headers: { 'content-type': 'text/html' } });
    const id = seed(app, 'Hi,\n\nThe "Services" link on madeupbarber.example opens a "Page not found" error.\n\nWant it fixed?');
    expect(await nightPrep(app.ctx, app.clock.now(), false)).toBe(1);
    expect(app.ctx.db.prepare('SELECT status FROM agent_outbox WHERE id = ?').get(id)).toEqual({ status: 'held' });
    expect(await nightPrep(app.ctx, app.clock.now(), false)).toBe(0);
    expect(app.ctx.actions.undoMechanic('mech.night.')).toEqual({ undone: 1, failed: 0 });
    expect(app.ctx.db.prepare('SELECT status FROM agent_outbox WHERE id = ?').get(id)).toEqual({ status: 'ready' });
  });

  it('leaves alone a letter the owner let go after the hold: his «yes» stands (30.12)', async () => {
    app = createTestApp({ now: '2026-12-15T02:30:00Z', modules: ['agents', 'leads'] });
    app.http.handler = () => new Response(PAGE, { status: 200, headers: { 'content-type': 'text/html' } });
    const id = seed(app, 'Hi,\n\nThe "Services" link on madeupbarber.example opens a "Page not found" error.\n\nWant it fixed?');
    expect(await nightPrep(app.ctx, app.clock.now(), false)).toBe(1);
    expect(outboxService(app.ctx).release(id).find((x) => x.id === id)).toMatchObject({ status: 'ready' });
    expect(await nightPrep(app.ctx, new Date('2026-12-16T02:30:00Z'), false)).toBe(0);
    expect(app.ctx.db.prepare('SELECT status, approved_by FROM agent_outbox WHERE id = ?').get(id)).toEqual({ status: 'ready', approved_by: 'owner' });
  });

  it('gives a still-slow letter today’s figures, and brings back one held only for its figures (23.12)', async () => {
    app = createTestApp({ now: '2026-12-15T02:30:00Z', modules: ['agents', 'leads'] });
    const slow = (sec: string, score: number) =>
      `Hi,\n\nOn a typical mobile connection the main content of madeupbarber.example takes about ${sec} seconds to appear, and Google's phone test (PageSpeed) gives the site ${score} out of 100.\n\nWant me to set it up?`;
    // the look itself (presend.test.ts: judge and refreshSpeed): the site is still slow, at 12.1 s and 38/100 today
    vi.spyOn(leadsService(app.ctx).site, 'recheckBeforeSend').mockImplementation(async (_id, body) => ({ ok: true, reason: '', checked: 'факты подтверждены', body: body.includes(slow('12.1', 38)) ? undefined : slow('12.1', 38) }));
    const ready = seed(app, slow('8.1', 34));
    const held = seed(app, slow('27.5', 39));
    app.ctx.db
      .prepare("UPDATE agent_outbox SET status = 'held', issues = 'ночью перед отправкой: цифры в письме устарели', error = '[перепроверка] цифры в письме устарели: сейчас PageSpeed 46/100, 17 с (в письме 39/100, 27.5 с)' WHERE id = ?")
      .run(held);
    expect(await nightPrep(app.ctx, app.clock.now(), false)).toBe(0);
    const row = (id: number) => app!.ctx.db.prepare('SELECT status, body, error FROM agent_outbox WHERE id = ?').get(id) as { status: string; body: string; error: string };
    expect(row(ready)).toMatchObject({ status: 'ready', body: slow('12.1', 38) });
    expect(row(held)).toMatchObject({ status: 'ready', body: slow('12.1', 38), error: '' });
    // the undo: the old text, and the hold for the one that was held
    expect(app.ctx.actions.undoMechanic('mech.night.')).toEqual({ undone: 2, failed: 0 });
    expect(row(ready)).toMatchObject({ status: 'ready', body: slow('8.1', 34) });
    expect(row(held)).toMatchObject({ status: 'held', body: slow('27.5', 39), error: expect.stringMatching(/^\[перепроверка\] цифры в письме устарели/) });
  });

  it('does nothing by day, in «Тишина» or switched off', async () => {
    app = createTestApp({ now: '2026-12-15T12:00:00Z', modules: ['agents', 'leads'] });
    seed(app, 'Hi,\n\nThe "Services" link opens a "Page not found" error.');
    expect(await nightPrep(app.ctx, app.clock.now(), false)).toBe(0);
    expect(await nightPrep(app.ctx, new Date('2026-12-16T02:30:00Z'), true)).toBe(0);
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, nightPrep: false } });
    expect(await nightPrep(app.ctx, new Date('2026-12-16T02:30:00Z'), false)).toBe(0);
  });
});
