import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { portfolioContract } from './contract';
import { isProvider, nameMatches, normName, type RawVisit } from './service';
import { portfolioService } from './main';

let app: TestApp;
afterEach(() => app?.close());

const NOW = '2026-11-20T15:00:00';
const SECRET = 'x'.repeat(32);

const view = (pid: string, at: string, extra: Partial<RawVisit> = {}): RawVisit => ({ key: `v:${Date.parse(at)}:${pid}:view`, kind: 'view', at, pid, vid: `vid-${pid}`, city: 'Warsaw', country: 'PL', org: 'Orange Polska S.A.', device: 'desktop', ...extra });
const leave = (pid: string, at: string, extra: Partial<RawVisit> = {}): RawVisit => ({ key: `v:${Date.parse(at)}:${pid}:leave`, kind: 'leave', at, pid, sec: 40, scroll: 50, seen: ['prices'], clicks: [], ...extra });

describe('portfolio names', () => {
  it('drops legal forms and accents, matches whole words only', () => {
    expect(normName('Nordwave Sp. z o.o.')).toBe('nordwave');
    expect(normName('Wyborny Upominek S.A.')).toBe('wyborny upominek');
    expect(nameMatches('Nordwave Sp. z o.o.', 'Nordwave')).toBe(true);
    expect(nameMatches('Tablio Wire Ltd', 'Tablio')).toBe(true);
    // a short name must be the whole name, a long one must be whole words
    expect(nameMatches('ABC Telecom', 'AB')).toBe(false);
    expect(nameMatches('Nordwavex Labs', 'Nordwave')).toBe(false);
  });

  it('knows providers and clouds are not companies, but does not flag words that only contain them', () => {
    expect(isProvider('Orange Polska S.A.')).toBe(true);
    expect(isProvider('Google LLC')).toBe(true);
    expect(isProvider('Display Studio')).toBe(false);
  });
});

describe('portfolio visits', () => {
  it('a page view and its leave become one visit in any order; the longest leave wins', () => {
    app = createTestApp({ now: NOW, modules: ['leads', 'portfolio'] });
    const svc = portfolioService(app.ctx);
    svc.ingest([leave('aaaaaaaa1', '2026-11-20T10:01:00.000Z', { sec: 20 })]);
    svc.ingest([view('aaaaaaaa1', '2026-11-20T10:00:00.000Z'), leave('aaaaaaaa1', '2026-11-20T10:03:00.000Z', { sec: 95, scroll: 80, seen: ['contact'], clicks: ['useme.com/p/x'] })]);
    const b = app.client(portfolioContract);
    return b.board().then((board) => {
      expect(board.recent).toHaveLength(1);
      const v = board.recent[0]!;
      expect(v.sec).toBe(95);
      expect(v.scroll).toBe(80);
      expect(v.seen.sort()).toEqual(['contact', 'prices']);
      expect(v.clicks).toEqual(['useme.com/p/x']);
      expect(v.city).toBe('Warsaw');
      expect(board.totals.today.views).toBe(1);
      expect(board.totals.contactPct).toBe(100);
    });
  });

  it('a visit from a watched company (or through a tagged link) is news once; a provider network is not', () => {
    app = createTestApp({ now: NOW, modules: ['leads', 'portfolio'] });
    const svc = portfolioService(app.ctx);
    svc.watchAdd('Nordwave', 'Junior GTM');
    svc.watchAdd('Orange', 'should never match a provider');
    const r = svc.ingest([view('bbbbbbbb1', '2026-11-20T11:00:00.000Z', { org: 'Nordwave Sp. z o.o.' }), view('cccccccc1', '2026-11-20T11:05:00.000Z'), view('dddddddd1', '2026-11-20T11:06:00.000Z', { src: 'cv-acme' })]);
    expect(r.news.map((n) => n.matchName || n.src)).toEqual(['Nordwave', 'cv-acme']);
    // the same notes again (an acknowledgement got lost): saved once, no second toast
    expect(svc.ingest([view('bbbbbbbb1', '2026-11-20T11:00:00.000Z', { org: 'Nordwave Sp. z o.o.' })]).news).toEqual([]);
  });

  it('adding a company later recognises its earlier visits', async () => {
    app = createTestApp({ now: NOW, modules: ['leads', 'portfolio'] });
    const svc = portfolioService(app.ctx);
    svc.ingest([view('eeeeeeee1', '2026-11-19T09:00:00.000Z', { org: 'Helpmed Sp. z o.o.' })]);
    const pf = app.client(portfolioContract);
    expect((await pf.board()).recent[0]!.matchName).toBe('');
    await pf.watchAdd({ name: 'Helpmed', note: '' });
    const board = await pf.board();
    expect(board.recent[0]!.matchName).toBe('Helpmed');
    expect(board.watch[0]!.visits).toBe(1);
  });

  it('sync takes the notes with the key, saves them, acknowledges them and tells about a watched company', async () => {
    app = createTestApp({ now: NOW, modules: ['leads', 'portfolio'] });
    app.ctx.secrets.set('portfolio.secret', SECRET);
    portfolioService(app.ctx).watchAdd('Tablio', '');
    const notes = [view('ffffffff1', '2026-11-20T14:00:00.000Z', { org: 'Tablio Sp. z o.o.' }), leave('ffffffff1', '2026-11-20T14:02:00.000Z')];
    let acked: string[] = [];
    app.http.handler = async (url, init) => {
      expect(url).toBe('https://madetobetouched.pages.dev/api/admin/visits');
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${SECRET}`);
      if (init?.method === 'POST') {
        acked = (JSON.parse(String(init.body)) as { done: string[] }).done;
        return Response.json({ ok: true });
      }
      return Response.json({ visits: notes });
    };
    const s = await app.client(portfolioContract).sync();
    expect(s.lastError).toBe('');
    expect(s.took).toBe(2);
    expect(acked).toEqual(notes.map((n) => n.key));
    expect(app.notifier.shown.map((n) => n.title)).toEqual(['> Tablio открыли портфолио']);
  });

  it('a wrong key says so and keeps nothing half-done', async () => {
    app = createTestApp({ now: NOW, modules: ['leads', 'portfolio'] });
    app.ctx.secrets.set('portfolio.secret', SECRET);
    app.http.handler = () => new Response('no', { status: 401 });
    const s = await app.client(portfolioContract).sync();
    expect(s.lastError).toMatch(/VISITS_SECRET/);
    expect((await app.client(portfolioContract).board()).recent).toEqual([]);
  });

  it('without the key nothing is asked', async () => {
    app = createTestApp({ now: NOW, modules: ['leads', 'portfolio'] });
    const s = await app.client(portfolioContract).sync();
    expect(s.configured).toBe(false);
    expect(app.http.calls).toEqual([]);
  });

  it('«это был я» takes that browser’s visits of the day out of every count, and they can come back', async () => {
    app = createTestApp({ now: NOW, modules: ['leads', 'portfolio'] });
    const svc = portfolioService(app.ctx);
    svc.ingest([
      view('mmmmmmmm1', '2026-11-20T10:00:00.000Z', { vid: 'same-browser' }),
      view('mmmmmmmm2', '2026-11-20T12:00:00.000Z', { vid: 'same-browser' }),
      view('vvvvvvvv1', '2026-11-20T13:00:00.000Z', { vid: 'a-visitor', city: 'Kraków' }),
    ]);
    const pf = app.client(portfolioContract);
    const before = await pf.board();
    expect(before.totals.today.views).toBe(3);
    const mineId = before.recent.find((v) => v.at === '2026-11-20T10:00:00.000Z')!.id;
    expect((await pf.markMine({ id: mineId, mine: true })).changed).toBe(2);
    const after = await pf.board();
    expect(after.totals.today).toEqual({ views: 1, visitors: 1 });
    expect(after.totals.all).toBe(1);
    expect(after.recent.map((v) => v.city)).toEqual(['Kraków']);
    expect(after.mine).toBe(2);
    expect((await pf.unmarkAll()).changed).toBe(2);
    expect((await pf.board()).totals.today.views).toBe(3);
  });
});
