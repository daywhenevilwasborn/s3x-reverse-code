import { afterEach, describe, expect, it } from 'vitest';
import { actionsContract } from '@shared/contracts/core';
import { silentLogger } from '@main/core/logger';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { signalsContract } from './contract';
import { handleWebhook, normalizeTs, parseFeedPayload, WEBHOOK_SECRET_HEADER } from './inbound';
import { pollFeedOnce, signalsService } from './main';
import { WebhookListener } from './net';

let app: TestApp;
afterEach(() => app?.close());

const NOW = '2026-10-15T10:00:00.000Z';
const SECRET = 'local-tools-secret-0123456789';

describe('inbound feed parsing', () => {
  it('validates events one by one and de-duplicates ids inside a batch', () => {
    const batch = parseFeedPayload(
      {
        events: [
          { id: 1, type: 'user.registered', title: 'Новый пользователь', ts: 1_760_000_000 },
          { id: '1', type: 'user.registered', title: 'дубль' },
          { id: 2, type: 'order.paid', title: 'Заказ оплачен', url: 'javascript:alert(1)', ts: 'not a date' },
          { type: 'no id', title: 'без id' },
          { id: 3, title: '' },
        ],
      },
      NOW,
    );
    expect(batch.events.map((e) => e.externalId)).toEqual(['1', '2']);
    expect(batch.rejected).toBe(2);
    expect(batch.events[0]?.ts).toBe(new Date(1_760_000_000_000).toISOString());
    expect(batch.events[1]).toMatchObject({ url: null, ts: NOW });
    expect(parseFeedPayload([], NOW).error).toMatch(/events/);
  });

  it('normalises timestamps given in seconds, milliseconds or ISO', () => {
    expect(normalizeTs(1_700_000_000, NOW)).toBe('2023-11-14T22:13:20.000Z');
    expect(normalizeTs(1_700_000_000_000, NOW)).toBe('2023-11-14T22:13:20.000Z');
    expect(normalizeTs('2026-10-01T12:00:00+02:00', NOW)).toBe('2026-10-01T10:00:00.000Z');
    expect(normalizeTs(undefined, NOW)).toBe(NOW);
  });
});

describe('local webhook handler', () => {
  const request = (overrides: Partial<Parameters<typeof handleWebhook>[0]> = {}) => ({
    method: 'POST',
    path: '/signal',
    headers: { 'content-type': 'application/json', [WEBHOOK_SECRET_HEADER]: SECRET },
    body: JSON.stringify({ type: 'backup.done', title: 'Бэкап готов' }),
    ...overrides,
  });

  it('accepts one event or a batch with the right secret', () => {
    expect(handleWebhook(request(), SECRET, NOW)).toMatchObject({ status: 202, body: { accepted: 1 } });
    const batch = handleWebhook(request({ path: '/signals', body: JSON.stringify({ events: [{ title: 'a' }, { title: 'b' }, { nope: 1 }] }) }), SECRET, NOW);
    expect(batch).toMatchObject({ status: 202, body: { accepted: 2, rejected: 1 } });
  });

  it('rejects wrong paths, methods, browsers, secrets, types and bodies', () => {
    expect(handleWebhook(request({ path: '/admin' }), SECRET, NOW).status).toBe(404);
    expect(handleWebhook(request({ method: 'GET' }), SECRET, NOW).status).toBe(405);
    expect(handleWebhook(request({ headers: { ...request().headers, origin: 'https://evil.example' } }), SECRET, NOW).status).toBe(403);
    expect(handleWebhook(request(), null, NOW).status).toBe(503);
    expect(handleWebhook(request({ headers: { ...request().headers, [WEBHOOK_SECRET_HEADER]: 'wrong' } }), SECRET, NOW).status).toBe(401);
    expect(handleWebhook(request({ headers: { [WEBHOOK_SECRET_HEADER]: SECRET, 'content-type': 'text/plain' } }), SECRET, NOW).status).toBe(415);
    expect(handleWebhook(request({ body: '{' }), SECRET, NOW).status).toBe(400);
    expect(handleWebhook(request({ body: JSON.stringify({ title: '' }) }), SECRET, NOW).status).toBe(400);
  });

  it('really listens on 127.0.0.1 and stores what it accepts', async () => {
    app = createTestApp({ modules: ['signals'] });
    const listener = new WebhookListener((events) => signalsService(app.ctx).ingest('webhook', events), () => SECRET, silentLogger);
    const status = await listener.start(0);
    expect(status.listening).toBe(true);
    const url = `http://127.0.0.1:${status.port}/signal`;
    const ok = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', [WEBHOOK_SECRET_HEADER]: SECRET }, body: JSON.stringify({ id: 'x1', title: 'Скрипт: бэкап готов' }) });
    expect(ok.status).toBe(202);
    const denied = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(denied.status).toBe(401);
    await listener.stop();
    expect((await app.client(signalsContract).list()).items.map((s) => s.title)).toEqual(['Скрипт: бэкап готов']);
  });
});

describe('signals module', () => {
  it('polls the HTTPS feed, de-duplicates by id and toasts once per batch', async () => {
    app = createTestApp({ modules: ['signals'] });
    app.ctx.secrets.set('feeds.pollUrl', 'https://s3x.example/api/events');
    app.ctx.secrets.set('feeds.pollToken', 'token-123');
    const payload = { events: [{ id: 'u1', type: 'user.registered', title: 'anna.k' }, { id: 'u2', type: 'user.registered', title: 'm.w' }] };
    app.http.handler = () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });

    expect(await pollFeedOnce(app.ctx)).toEqual({ received: 2, error: null });
    expect(await pollFeedOnce(app.ctx)).toEqual({ received: 0, error: null });
    expect(app.http.calls[0]?.init?.headers).toMatchObject({ Authorization: 'Bearer token-123' });
    expect(app.notifier.shown).toHaveLength(1);
    expect(app.notifier.shown[0]?.title).toBe('> сигналы получены');

    app.http.handler = () => new Response('oops', { status: 500 });
    expect(await pollFeedOnce(app.ctx)).toEqual({ received: 0, error: 'HTTP 500' });
    const status = await app.client(signalsContract).status();
    expect(status.feed).toMatchObject({ urlSet: true, tokenSet: true, lastError: 'HTTP 500', origin: 'https://s3x.example/…' });
    expect(status.unread).toBe(2);
    expect(await app.client(signalsContract).markRead({ all: true })).toBe(2);
  });

  it('posts to Discord only after the user confirms, with mentions disabled', async () => {
    app = createTestApp({ modules: ['signals'] });
    const signals = app.client(signalsContract);
    const actions = app.client(actionsContract);

    const unconfigured = await signals.queueDiscord({ content: 'тест' });
    const failed = await actions.confirm({ id: unconfigured.id });
    expect(failed).toMatchObject({ status: 'failed', error: expect.stringContaining('Discord webhook не настроен') });

    app.ctx.secrets.set('discord.webhookUrl', 'https://discord.com/api/webhooks/1234567890/abcDEF_ghi-jkl');
    app.http.handler = () => new Response(null, { status: 204 });
    const queued = await signals.queueDiscord({ content: '> сигнал 42: дроп «Void» в пятницу @everyone' });
    expect(queued).toMatchObject({ status: 'pending', outbound: true, source: 'user' });
    expect(app.http.calls).toHaveLength(0);

    const done = await actions.confirm({ id: queued.id });
    expect(done.status).toBe('done');
    expect(app.http.calls).toHaveLength(1);
    const call = app.http.calls[0]!;
    expect(call.url).toBe('https://discord.com/api/webhooks/1234567890/abcDEF_ghi-jkl');
    expect(JSON.parse(String(call.init?.body))).toEqual({ content: '> сигнал 42: дроп «Void» в пятницу @everyone', allowed_mentions: { parse: [] } });
  });
});
