import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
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

  it('does nothing by day, in «Тишина» or switched off', async () => {
    app = createTestApp({ now: '2026-12-15T12:00:00Z', modules: ['agents', 'leads'] });
    seed(app, 'Hi,\n\nThe "Services" link opens a "Page not found" error.');
    expect(await nightPrep(app.ctx, app.clock.now(), false)).toBe(0);
    expect(await nightPrep(app.ctx, new Date('2026-12-16T02:30:00Z'), true)).toBe(0);
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, nightPrep: false } });
    expect(await nightPrep(app.ctx, new Date('2026-12-16T02:30:00Z'), false)).toBe(0);
  });
});
