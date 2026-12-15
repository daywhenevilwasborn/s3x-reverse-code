import { afterEach, describe, expect, it } from 'vitest';
import { actionsContract } from '@shared/contracts/core';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { siteContract } from './contract';
import siteModule, { siteService } from './main';

let app: TestApp;
afterEach(() => app?.close());

const SECRET = 'operator-secret-0123456789';

describe('site module', () => {
  it('reports the site as up when something answers, down when nothing does', async () => {
    app = createTestApp({ modules: ['site'] });
    const site = app.client(siteContract);
    app.http.handler = () => new Response(null, { status: 307 });
    expect(await site.status()).toMatchObject({ url: 'http://localhost:3000', up: true, running: false, canStart: false, hasSecret: false });
    app.http.handler = () => {
      throw new Error('ECONNREFUSED');
    };
    expect((await site.status()).up).toBe(false);
  });

  it('needs the operator secret before asking for new accounts, and sends it as a header', async () => {
    app = createTestApp({ modules: ['site'] });
    const site = app.client(siteContract);
    await expect(site.newUsers({ sinceHours: 24 })).rejects.toMatchObject({ code: 'VALIDATION' });

    app.ctx.secrets.set('site.notifySecret', SECRET);
    app.http.handler = () => Response.json({ users: [{ nickname: 'noticedyou', designation: 'S3X-000006', createdAt: '2026-10-18T00:00:00.000Z' }] });
    const { users } = await site.newUsers({ sinceHours: 24 });
    expect(users).toEqual([{ nickname: 'noticedyou', designation: 'S3X-000006', createdAt: '2026-10-18T00:00:00.000Z' }]);
    const call = app.http.calls.at(-1)!;
    expect(call.url).toContain('/api/admin/new-users?since=');
    expect((call.init?.headers as Record<string, string> | undefined)?.['x-notify-secret']).toBe(SECRET);

    app.http.handler = () => Response.json({ error: 'unauthorized' }, { status: 401 });
    await expect(site.newUsers({ sinceHours: 24 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('sends nothing to the site until the user confirms', async () => {
    app = createTestApp({ modules: ['site'] });
    const site = app.client(siteContract);
    const actions = app.client(actionsContract);
    app.ctx.secrets.set('site.notifySecret', SECRET);
    app.http.handler = () => Response.json({ id: 'abc', number: 'T-000012' });

    const queued = await site.proposeTicket({ designation: 's3x-000023', collection: 'collection-01', entry: 'Collection 01 · Drop' });
    expect(queued).toMatchObject({ status: 'pending', outbound: true, source: 'user' });
    expect(app.http.calls).toHaveLength(0);

    const done = await actions.confirm({ id: queued.id });
    expect(done.status).toBe('done');
    const call = app.http.calls.at(-1)!;
    expect(call.url).toBe('http://localhost:3000/api/admin/tickets');
    expect(JSON.parse(String(call.init?.body))).toEqual({ action: 'issue', designation: 'S3X-000023', collection: 'collection-01', entry: 'Collection 01 · Drop', kind: 'ORDER TICKET' });
  });

  it('refuses a malformed holder number', async () => {
    app = createTestApp({ modules: ['site'] });
    await expect(app.client(siteContract).proposeCoupon({ designation: '23', title: 'x' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('keeps the last day of accounts for the dashboard and raises one toast per account', async () => {
    app = createTestApp({ modules: ['site'] });
    const svc = siteService(app.ctx);
    // without the secret nothing is asked and the dashboard shows nothing
    await svc.refreshRecent();
    expect(siteModule.counters?.(app.ctx, '2026-10-18')).toEqual([]);

    app.ctx.secrets.set('site.notifySecret', SECRET);
    app.http.handler = (url) =>
      url.includes('new-users')
        ? Response.json({ users: [{ nickname: 'a', designation: 'S3X-000030', createdAt: '2026-10-18T01:00:00.000Z' }, { nickname: 'b', designation: 'S3X-000031', createdAt: '2026-10-18T02:00:00.000Z' }] })
        : new Response(null, { status: 200 });
    await svc.refreshRecent();
    expect(svc.recent.map((u) => u.designation)).toEqual(['S3X-000030', 'S3X-000031']);
    expect(siteModule.counters?.(app.ctx, '2026-10-18')).toMatchObject([{ id: 'site.newUsers', value: 2, tone: 'ok' }]);
    const toasts = siteModule.reminders?.(app.ctx, new Date()) ?? [];
    expect(toasts.map((t) => t.key)).toEqual(['site:user:S3X-000030', 'site:user:S3X-000031']);
  });

  it('reads a profile and the coupon ledger through the operator API and inlines the avatar', async () => {
    app = createTestApp({ modules: ['site'] });
    const site = app.client(siteContract);
    app.ctx.secrets.set('site.notifySecret', SECRET);
    app.http.handler = (url) => {
      if (url.includes('/api/admin/profile')) {
        return Response.json({ designation: 'S3X-000006', nickname: 'noticedyou', avatarUrl: '/avatars/llivel.jpg', bio: 'hi', createdAt: '2026-08-16T00:00:00.000Z', reserved: false, signature: 'ink', background: 'film', passPublic: true, fragments: [{ type: 'discord_archetype', value: 'hush' }] });
      }
      if (url.endsWith('/avatars/llivel.jpg')) return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
      return Response.json({ coupons: [{ number: 'C-000001', holder: 'S3X-000006', nickname: 'noticedyou', stock: 'thermal', title: '-15%', detail: null, code: 'ABCD-2345', validUntil: '2027-01-01T00:00:00.000Z', usedAt: null, createdAt: '2026-10-18T00:00:00.000Z' }] });
    };
    const profile = await site.profile({ designation: 's3x-000006' });
    expect(profile).toMatchObject({ nickname: 'noticedyou', avatarData: 'data:image/jpeg;base64,AQID' });
    const { coupons } = await site.coupons({});
    expect(coupons[0]).toMatchObject({ code: 'ABCD-2345', usedAt: null });

    // a picture from some other host is never fetched
    app.http.handler = () => Response.json({ designation: 'S3X-000006', nickname: 'x', avatarUrl: 'https://evil.example/a.jpg', bio: null, createdAt: '2026-08-16T00:00:00.000Z', reserved: false, signature: null, background: null, passPublic: false, fragments: [] });
    expect((await site.profile({ designation: 'S3X-000006' })).avatarData).toBeNull();
    expect(app.http.calls.some((c) => c.url.includes('evil.example'))).toBe(false);
  });

  it('lists issued tickets with their state', async () => {
    app = createTestApp({ modules: ['site'] });
    app.ctx.secrets.set('site.notifySecret', SECRET);
    app.http.handler = () =>
      Response.json({ tickets: [{ number: 'T-000012', kind: 'ORDER TICKET', collection: 'collection-01', entry: 'Collection 01 · Drop', code: 'ABCD-2345', holder: 'S3X-000006', nickname: 'noticedyou', purchaser: 'S3X-000006', giftPending: false, createdAt: '2026-10-18T00:00:00.000Z', tornAt: null, deliveredAt: null, confirmedAt: null }] });
    const { tickets } = await app.client(siteContract).tickets({ designation: 'S3X-000006' });
    expect(tickets).toHaveLength(1);
    expect(app.http.calls.at(-1)!.url).toBe('http://localhost:3000/api/admin/tickets?designation=S3X-000006');
  });
});
