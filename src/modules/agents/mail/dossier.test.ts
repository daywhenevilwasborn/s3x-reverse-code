import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { changesOf, factsOf } from './dossier';
import { MOVED_MARK, OutboxService, UNSURE_MARK } from './outbox';
import { setMailerFactory } from './mailer';

let app: TestApp;
afterEach(() => {
  setMailerFactory(null);
  app?.close();
});

const detail = (problems: string[], extra: object = {}) => ({ problems, builder: null, year: null, reachable: true, checkAlive: false, proof: 4, ...extra }) as never;

describe('the facts of a letter, each with what it stands on (23.12)', () => {
  it('a speed fact stands on PageSpeed; the last look’s newer figures make it «stale», not «proven»', () => {
    const body = 'On a phone x.com takes about 8.1 seconds to show its main content, and Google PageSpeed gives it 34 out of 100.';
    const d = detail(['slow'], { speed: { score: 34, lcp: 8.1 } });
    const notes = 'pagespeed [2026-12-13]: 34/100, main content after 8.1 s (phone)';
    expect(factsOf(body, 'A website for X', d, notes, 'X', '2026-12-17T00:40:00Z')).toEqual([
      { claim: 'slow', sentence: expect.stringContaining('8.1 seconds'), state: 'proven', source: 'pagespeed', at: '2026-12-13', detail: '34/100, 8.1' },
    ]);
    const held = factsOf(body, '', d, notes, 'X', null, '[перепроверка] цифры в письме устарели: сейчас PageSpeed 38/100, 12.1 с (в письме 34/100, 8.1 с)');
    expect(held[0]).toMatchObject({ state: 'stale', detail: '38/100, 12.1', at: null });
  });

  it('a fact the check did not find is «not proven», and quoted words stand only on what the check wrote down', () => {
    const body = 'I could not find a way to book online on x.com. The "Contact Us" link and the "Gift Cards" button open an error page.';
    const facts = factsOf(body, '', detail(['broken_links']), 'site-check [2026-12-21]: broken_links (ссылка «Contact Us» → 404)', 'X', '2026-12-21T10:00:00Z');
    expect(facts.find((f) => f.claim === 'no_booking')).toMatchObject({ state: 'unproven', source: 'none' });
    expect(facts.find((f) => f.claim === 'broken_links')).toMatchObject({ state: 'proven', source: 'browser', at: '2026-12-21' });
    expect(facts.filter((f) => f.claim === 'quote').map((f) => [f.sentence, f.state])).toEqual([
      ['Contact Us', 'proven'],
      ['Gift Cards', 'unproven'],
    ]);
  });

  it('what changed after the «yes»: the address, the figures, the links, a sentence', () => {
    const before = { to: 'a@x.com', subject: 'S', body: 'It takes about 8.1 seconds, 34 out of 100. More at https://madetobetouched.pages.dev. Talk soon.' };
    const after = { to: 'b@x.com', subject: 'S', body: 'It takes about 12.1 seconds, 38 out of 100. Talk soon.' };
    expect(changesOf(before, after).map((c) => c.what)).toEqual(['to', 'figures', 'links', 'text']);
    expect(changesOf(before, after)[1]).toMatchObject({ before: '34/100, 8.1', after: '38/100, 12.1' });
    expect(changesOf(before, before)).toEqual([]);
    expect(changesOf(null, after)).toEqual([]);
  });
});

const FOOTER = `Lulu, madetobetouched / https://madetobetouched.pages.dev / ul. Przykładowa 1, 00-001 Wrocław, Poland / If you'd rather not hear from me, reply "no" and I won't write again.`;
const GOOD =
  "Hi, I'm Lulu, an independent web designer working remotely from Europe. On a phone, example.com doesn't adapt to the screen. I can build a free preview with your real menu and an order button. Want me to send it?";

async function setup(contact: string, notes: string) {
  app = createTestApp({ now: '2026-10-15T14:00:00Z', modules: ['agents', 'leads', 'templates'] });
  const api = app.client(agentsContract);
  const leads = app.client(leadsContract);
  const sent: { to: string }[] = [];
  setMailerFactory(() => ({ verify: async () => undefined, sendMail: async (m) => void sent.push(m) }));
  await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 5, enabled: true, password: 'app pass word' });
  await api.mailboxVerify({ region: 'us' });
  const lead = await leads.create({ name: 'Cafe One', channel: 'email', contact, city: 'Austin, TX', niche: 'cafe', language: 'en', url: '', notes });
  await leads.enqueue({ ids: [lead.id] });
  const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
  const task = await api.taskCreate({ agentId: letters.id, title: 'Письма США', brief: '' });
  const svc = new OutboxService(app.ctx, agentsService(app.ctx));
  svc.ingest(task.id, 'us', `## Лид #${lead.id}: Test\n**Канал:** email\n**Причина (из проверки):** x\n**Тема:** A website for Cafe One\n**Текст:** ${GOOD}\n\n${FOOTER}`, () => false);
  const [item] = await api.outbox();
  return { api, sent, svc, item: item!, task };
}

describe('the «yes» is bound to the letter it was given to (23.12)', () => {
  it('a letter the owner let go whose address moves at the send waits for him again, then goes to the new address', async () => {
    const { api, sent, svc, item } = await setup('webmaster@example.com', 'адреса на сайте: info@example.com');
    await api.outboxRelease({ id: item.id });
    let d = await api.outboxDossier({ id: item.id });
    expect(d!.approval).toMatchObject({ by: 'owner', known: true, changes: [] });

    await expect(svc.send(item.id, false)).rejects.toThrow(/адрес сменился/);
    expect(sent).toEqual([]);
    const held = (await api.outbox()).find((o) => o.id === item.id)!;
    expect(held.status).toBe('held');
    expect(held.issues[0]).toContain(MOVED_MARK);
    d = await api.outboxDossier({ id: item.id });
    expect(d!.approval.by).toBe('');

    await api.outboxRelease({ id: item.id });
    await svc.send(item.id, false);
    expect(sent.map((m) => m.to)).toEqual(['info@example.com']);
    // what went is what the owner let go the second time: the new address included
    d = await api.outboxDossier({ id: item.id });
    expect(d!.status).toBe('sent');
    expect(d!.approval.by).toBe('owner');
    expect(d!.approval.changes).toEqual([]);
  });

  it('the dossier names the task, its writer and the address check', async () => {
    const { api, item, task } = await setup('owner@example.com', '');
    const d = await api.outboxDossier({ id: item.id });
    expect(d!.task).toMatchObject({ id: task.id, title: 'Письма США' });
    expect(d!.address).toMatchObject({ to: 'owner@example.com', ownDomain: false, catchAll: false });
    expect(d!.status).toBe('held');
    expect(await api.outboxDossier({ id: 999 })).toBeNull();
  });
});

describe('a send whose outcome is unknown is not retried blindly (23.12)', () => {
  it('a timeout while the text was being handed over marks the letter «unknown»; a failed connection does not', async () => {
    const { sentUnknown } = await import('./outbox');
    expect(sentUnknown(Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', command: 'DATA' }))).toBe(true);
    expect(sentUnknown(Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT', command: 'CONN' }))).toBe(false);
    expect(sentUnknown(Object.assign(new Error('Greeting never received'), { code: 'ETIMEDOUT' }))).toBe(false);
    expect(sentUnknown(new Error('Invalid login: 535 Authentication failed'))).toBe(false);
    expect(sentUnknown(Object.assign(new Error('Client network socket disconnected'), { code: 'ECONNRESET' }))).toBe(true);

    const { api, svc, item } = await setup('owner@example.com', '');
    setMailerFactory(() => ({
      verify: async () => undefined,
      sendMail: async () => {
        throw Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', command: 'DATA' });
      },
    }));
    await expect(svc.send(item.id)).rejects.toThrow(/не отправилось/);
    const after = (await api.outbox()).find((o) => o.id === item.id)!;
    expect(after.status).toBe('failed');
    expect(after.error).toContain(UNSURE_MARK);
    expect(after.issues.join(' ')).toContain('Отправленные');
  });
});
