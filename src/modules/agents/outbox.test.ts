import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { agentsContract } from './contract';
import { agentsService } from './main';
import { inWindow, OutboxService, parseDraft, setMailerFactory, tidyBody } from './outbox';
import { splitDrafts } from './letter-style';

let app: TestApp;
afterEach(() => {
  setMailerFactory(null);
  app?.close();
});

const FOOTER = `Lulu, madetobetouched / https://madetobetouched.pages.dev / ul. Przykładowa 1, 00-001 Wrocław, Poland / If you'd rather not hear from me, reply "no" and I won't write again.`;
const draft = (id: number, subject: string, text: string) => `## Лид #${id}: Test
**Канал:** email
**Причина (из проверки):** x
**Тема:** ${subject}
**Текст:** ${text}

${FOOTER}`;

const GOOD = "Hi, I'm Lulu, an independent web designer working remotely from Europe. On a phone, example.com doesn't adapt to the screen. I can build a free preview with your real menu and an order button. Want me to send it?";

const IN_WINDOW = '2026-10-15T14:00:00Z'; // Thursday 16:00 in Warsaw

async function setup(now = IN_WINDOW) {
  app = createTestApp({ now, modules: ['agents', 'leads', 'templates'] });
  const api = app.client(agentsContract);
  const leads = app.client(leadsContract);
  const sent: { to: string; subject: string; text: string; headers?: Record<string, string> }[] = [];
  let fail = false;
  setMailerFactory(() => ({
    verify: async () => {
      if (fail) throw new Error('auth failed');
    },
    sendMail: async (m) => {
      if (fail) throw new Error('smtp down');
      sent.push(m);
    },
  }));
  await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 5, enabled: true, password: 'app pass word' });
  const lead = await leads.create({ name: 'Cafe One', channel: 'email', contact: 'owner@example.com', city: 'Austin, TX', niche: 'cafe', language: 'en', url: '' });
  await leads.enqueue({ ids: [lead.id] });
  const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
  const task = await api.taskCreate({ agentId: letters.id, title: 'Письма США', brief: '' });
  const svc = new OutboxService(app.ctx, agentsService(app.ctx));
  return { api, leads, sent, svc, lead, task, setFail: (v: boolean) => (fail = v) };
}

describe('outbox', () => {
  it('parses a draft block and puts the footer on separate lines', () => {
    const [b] = splitDrafts(draft(7, 'A website for Cafe One', GOOD));
    const d = parseDraft(b!)!;
    expect(d.leadId).toBe(7);
    expect(d.subject).toBe('A website for Cafe One');
    expect(d.body).toContain('ul. Przykładowa 1, 00-001 Wrocław, Poland\n\nIf you\'d rather');
    expect(tidyBody('x\n---')).toBe('x');
    expect(parseDraft({ heading: 'Лид #1: A', body: '**Канал:** instagram\n**Тема:** не нужна\n**Текст:** hi' })).toBeNull();
  });

  it('knows the working hours of each region in Warsaw time', () => {
    expect(inWindow('us', new Date('2026-10-15T14:00:00Z'))).toBe(true); // 16:00 Thu
    expect(inWindow('us', new Date('2026-10-15T08:00:00Z'))).toBe(false); // 10:00 Warsaw: USA is asleep
    expect(inWindow('pl', new Date('2026-10-15T08:00:00Z'))).toBe(true);
    expect(inWindow('pl', new Date('2026-10-17T08:00:00Z'))).toBe(false); // Saturday
  });

  it('keeps the autosender off until the connection is verified, then sends one clean letter and marks the lead', async () => {
    const { api, leads, sent, svc, lead, task } = await setup();
    await expect(api.mailboxAuto({ region: 'us', on: true })).rejects.toThrow();
    const verified = await api.mailboxVerify({ region: 'us' });
    expect(verified.find((m) => m.region === 'us')!.verifiedAt).not.toBeNull();
    expect(JSON.stringify(verified)).not.toContain('app pass word');
    await api.mailboxAuto({ region: 'us', on: true });

    agentsService(app.ctx).setTaskState(task.id, 'waiting', 'drafts');
    expect(svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false)).toBe(1);
    expect((await api.outbox())[0]!.status).toBe('ready');
    expect(await svc.tick()).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('owner@example.com');
    expect(sent[0]!.text).toContain('reply "no"');
    expect(sent[0]!.headers?.['List-Unsubscribe']).toContain('unsubscribe');
    expect((await leads.get({ id: lead.id })).lead.status).toBe('sent');
    expect((await api.outbox())[0]!.status).toBe('sent');
    expect((await api.tasks({})).find((t) => t.id === task.id)!.status).toBe('done');
    // one letter per lead, and a pause between letters
    expect(await svc.tick()).toBe(0);
  });

  it('holds a draft that breaks the style: only by hand, never by itself', async () => {
    const { api, sent, svc, lead, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    await api.mailboxAuto({ region: 'us', on: true });
    svc.ingest(task.id, 'us', draft(lead.id, 'A website', `${GOOD} Starter $390 for one page.`), () => false);
    const [item] = await api.outbox();
    expect(item!.status).toBe('held');
    expect(item!.issues.join(' ')).toContain('цена');
    expect(await svc.tick()).toBe(0);
    expect(sent).toHaveLength(0);
    await api.outboxSend({ id: item!.id });
    expect(sent).toHaveLength(1);
  });

  it('does not send outside the working hours', async () => {
    const { api, sent, svc, lead, task } = await setup('2026-10-15T08:00:00Z');
    await api.mailboxVerify({ region: 'us' });
    await api.mailboxAuto({ region: 'us', on: true });
    svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false);
    expect(await svc.tick()).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it('switches the autosender off after three failures in a row', async () => {
    const { api, svc, lead, task, setFail } = await setup();
    await api.mailboxVerify({ region: 'us' });
    await api.mailboxAuto({ region: 'us', on: true });
    svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false);
    setFail(true);
    const [item] = await api.outbox();
    for (let i = 0; i < 3; i += 1) await expect(svc.send(item!.id)).rejects.toThrow();
    const box = (await api.mailboxes()).find((m) => m.region === 'us')!;
    expect(box.auto).toBe(false);
    expect(box.lastError).toContain('smtp down');
  });

  it('forgets the verification when the password changes', async () => {
    const { api } = await setup();
    await api.mailboxVerify({ region: 'us' });
    const before = (await api.mailboxes()).find((m) => m.region === 'us')!;
    expect(before.verifiedAt).not.toBeNull();
    const after = await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 5, enabled: true, password: 'new-one' });
    expect(after.find((m) => m.region === 'us')!.verifiedAt).toBeNull();
  });
});
