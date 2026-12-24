import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { AltarService } from '../../altar/service';
import { gigsToAltar, usemeJobKey } from './recipes/gigs';

let app: TestApp;
afterEach(() => app?.close());

const job = (n: number, slug = 'strona-www') => `https://useme.com/pl/jobs/${slug},${n}/`;

describe('the hunter’s Useme cards on the Altar (2026-12-11)', () => {
  it('knows one job under a changed slug, a lost slash or a query', () => {
    expect(usemeJobKey(job(148587))).toBe('148587');
    expect(usemeJobKey('https://useme.com/pl/jobs/logo-nowe,148587')).toBe('148587');
    expect(usemeJobKey('https://useme.com/pl/jobs/logo,148587/?utm=x')).toBe('148587');
    expect(usemeJobKey('https://example.com/Job/')).toBe('https://example.com/job');
  });

  it('settles the cards answered in «Заказы» and never puts one job up twice', () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['gigs', 'bids', 'agents', 'altar'] });
    const db = app.ctx.db;
    const now = app.clock.now().toISOString();
    const altar = new AltarService(app.ctx);
    const gig = (n: number, status: string, score = 8): void => {
      db.prepare("INSERT INTO gigs (source, ext_id, title, url, score, status, fetched_at, summary) VALUES ('useme', ?, ?, ?, ?, ?, ?, 'opis')").run(String(n), `Zlecenie ${n}`, job(n), score, status, now);
    };
    const card = (n: number, offers: number): number =>
      altar.submit({ kind: 'other', pipeline: 'useme', niche: 'strony', title: `Оферта на Useme: Zlecenie ${n}`, body: `Заказ: ${job(n)}\nоферт уже: ${offers}`, files: [], price: null, currency: '' }).id;
    // a card still waiting, whose job got more offers since; a job skipped in «Заказы»; a job bid on under another slug
    gig(1001, 'new');
    const waiting = card(1001, 3);
    gig(1003, 'skip');
    const skipped = card(1003, 1);
    const answered = card(1004, 5);
    db.prepare("INSERT INTO bids (title, url, price, sent_on, created_at, updated_at) VALUES ('Zlecenie 1004', ?, 900, '2026-12-10', ?, ?)").run(job(1004, 'inna-nazwa'), now, now);
    gig(1002, 'new');
    gig(1005, 'new', 3);

    expect(gigsToAltar({ ctx: app.ctx })).toBe(1);
    expect(altar.get(answered)).toMatchObject({ status: 'published', url: job(1004) });
    expect(altar.get(skipped).status).toBe('rejected');
    expect(altar.get(waiting).status).toBe('waiting');
    const useme = altar.list({}).filter((i) => i.pipeline === 'useme');
    expect(useme.filter((i) => i.body.includes(job(1001)))).toHaveLength(1);
    expect(useme.filter((i) => i.body.includes(job(1002)))).toHaveLength(1);
    expect(useme.some((i) => i.body.includes(job(1005)))).toBe(false);
    // the next run finds nothing new
    expect(gigsToAltar({ ctx: app.ctx })).toBe(0);
  });
});
