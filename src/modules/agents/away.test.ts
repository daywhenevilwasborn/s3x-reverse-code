import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from './services';
import { presenceTick } from './background';
import { awaySections, awayText } from './away';

let app: TestApp;
afterEach(() => app?.close());

const SINCE = '2026-11-20T00:00:00.000Z';
const AFTER = '2026-11-21T10:00:00.000Z';
const BEFORE = '2026-11-19T10:00:00.000Z';

function seed(a: TestApp): void {
  const db = a.ctx.db;
  const lead = (name: string, status: string, created: string, updated: string) =>
    Number(
      db
        .prepare("INSERT INTO leads (name, channel, contact, city, language, status, search_text, created_at, updated_at) VALUES (?, 'email', ?, 'Austin, TX', 'en', ?, '', ?, ?)")
        .run(name, `${name.replace(/\W/g, '')}@x.test`, status, created, updated).lastInsertRowid,
    );
  const cafe = lead('Cafe One', 'replied', BEFORE, AFTER);
  lead('Old Shop', 'new', BEFORE, BEFORE);
  lead('New Salon', 'new', AFTER, AFTER);
  db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at, sent_at) VALUES ('us', 'us.2', ?, 'a@x.test', 'Your booking page', 'b', 'sent', '', ?, ?)").run(cafe, AFTER, AFTER);
  const held = lead('Held Lead', 'queued', BEFORE, BEFORE);
  db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', 'us.2', ?, 'a@x.test', 'Held one', 'b', 'held', '', ?)").run(held, AFTER);
  db.prepare('INSERT INTO fo_lead_calls (lead_id, mark, note, at) VALUES (?, ?, ?, ?)').run(cafe, 'interested', 'call back Monday', AFTER);
  db.prepare("INSERT INTO portfolio_visits (pid, vid, at, mine, match_name) VALUES ('p1', 'v1', ?, 0, 'Tablio')").run(AFTER);
  db.prepare("INSERT INTO portfolio_visits (pid, vid, at, mine) VALUES ('p2', 'v2', ?, 1)").run(AFTER);
}

describe('«пока тебя не было» for the whole of REVERSE (22.11)', () => {
  it('tells only what happened since, from real rows, his own visits left out', () => {
    app = createTestApp({ modules: ['leads', 'agents', 'frontoffice', 'portfolio', 'altar', 'bids', 'gigs'] });
    seed(app);
    const sections = awaySections(app.ctx.db, SINCE, [{ label: 'чтение входящих', lastError: 'IMAP timeout' }]);
    const by = Object.fromEntries(sections.map((s) => [s.key, s]));
    expect(by['calls']!.count).toBe(1);
    expect(by['calls']!.lines[0]).toBe('Cafe One — interested: call back Monday');
    expect(by['replies']!.lines[0]).toBe('Cafe One — replied');
    expect(by['letters']!.title).toBe('письма: ушло 1 · ждут «отпустить»: 1');
    expect(by['portfolio']!.count).toBe(1);
    expect(by['portfolio']!.lines).toEqual(['Tablio']);
    expect(by['leads']!.count).toBe(1);
    expect(by['broken']!.lines[0]).toBe('чтение входящих: IMAP timeout');
    // nothing on the Altar, no orders, no offers moved: no empty sections
    expect(by['altar']).toBeUndefined();
    expect(by['gigs']).toBeUndefined();
    expect(by['bids']).toBeUndefined();
    const text = awayText({ since: SINCE, done: 2, waiting: 1, failed: 0, sections });
    expect(text.split('\n')[0]).toBe('Пока тебя не было (с 2026-11-20 00:00 UTC):');
    expect(text).toContain('· офис: готово 2, ждёт «да» 1');
    expect(text).toContain('   – Cafe One — interested: call back Monday');
  });

  it('says nothing when nothing happened', () => {
    app = createTestApp({ modules: ['leads', 'agents'] });
    expect(awaySections(app.ctx.db, SINCE)).toEqual([]);
  });

  it('notices the absence by the idle time and starts the report where he left', () => {
    app = createTestApp({ modules: ['leads', 'agents', 'frontoffice', 'portfolio'], now: '2026-11-22T09:00:00' });
    seed(app);
    const svc = agentsService(app.ctx);
    svc.setMeta('last_seen', '2026-11-03T02:08:02.170Z');
    let idle = 0;
    (app.ctx.platform as { idleSeconds?: () => number }).idleSeconds = () => idle;
    const show = vi.spyOn(app.ctx.notifier, 'show');
    const at = (iso: string) => new Date(iso);
    presenceTick(app.ctx, svc, at('2026-11-22T09:00:00'));
    // three hours without the keyboard or the mouse
    idle = 3 * 3600;
    presenceTick(app.ctx, svc, at('2026-11-22T12:00:00'));
    expect(svc.meta('away_began')).toBe(new Date(at('2026-11-22T09:00:00').getTime()).toISOString());
    // back at the computer
    idle = 5;
    presenceTick(app.ctx, svc, at('2026-11-22T12:01:00'));
    expect(svc.meta('away_began')).toBe('');
    expect(svc.meta('last_seen')).toBe(new Date(at('2026-11-22T09:00:00').getTime()).toISOString());
    expect(show).toHaveBeenCalledTimes(0); // the seeded rows are older than the absence: nothing to tell, no toast
    // a short break (40 min) is not an absence worth a report
    idle = 40 * 60;
    presenceTick(app.ctx, svc, at('2026-11-22T13:00:00'));
    idle = 2;
    presenceTick(app.ctx, svc, at('2026-11-22T13:01:00'));
    expect(svc.meta('last_seen')).toBe(new Date(at('2026-11-22T09:00:00').getTime()).toISOString());
  });

  it('a toast with the gist when something did happen while he was away', () => {
    app = createTestApp({ modules: ['leads', 'agents', 'frontoffice', 'portfolio'], now: '2026-11-21T08:00:00' });
    seed(app);
    const svc = agentsService(app.ctx);
    let idle = 0;
    (app.ctx.platform as { idleSeconds?: () => number }).idleSeconds = () => idle;
    const show = vi.spyOn(app.ctx.notifier, 'show');
    presenceTick(app.ctx, svc, new Date('2026-11-21T08:00:00Z'));
    idle = 4 * 3600;
    presenceTick(app.ctx, svc, new Date('2026-11-21T12:00:00Z'));
    idle = 1;
    presenceTick(app.ctx, svc, new Date('2026-11-21T12:02:00Z'));
    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.calls[0]![0].title).toBe('Пока тебя не было');
    expect(show.mock.calls[0]![0].body).toContain('звонки друга: 1 отметка');
  });
});
