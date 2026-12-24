import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { leadsService } from '@modules/leads/main';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { InboxService } from './inbox';
import { OutboxService, RESEND_MARK } from './outbox';
import { setMailerFactory } from './mailer';

let app: TestApp;
afterEach(() => {
  setMailerFactory(null);
  app?.close();
});

const FOOTER = `Lulu, madetobetouched / https://madetobetouched.pages.dev / ul. Przykładowa 1, 00-001 Wrocław, Poland / If you'd rather not hear from me, reply "no" and I won't write again.`;
const GOOD =
  "Hi, I'm Lulu, an independent web designer working remotely from Europe. On a phone, example.com doesn't adapt to the screen. I can build a free preview with your real menu and an order button. Want me to send it?";
const draft = (id: number) =>
  `## Лид #${id}: Test\n**Канал:** email\n**Причина (из проверки):** x\n**Тема:** A website for Cafe One\n**Текст:** ${GOOD}\n\n${FOOTER}`;

async function setup(contact: string, notes: string) {
  app = createTestApp({ now: '2026-10-15T14:00:00Z', modules: ['agents', 'leads', 'templates'] });
  const api = app.client(agentsContract);
  const leads = app.client(leadsContract);
  const sent: { to: string }[] = [];
  setMailerFactory(() => ({ verify: async () => undefined, sendMail: async (m) => void sent.push(m) }));
  await api.mailboxSave({
    region: 'us',
    preset: 'proton',
    host: '127.0.0.1',
    port: 1025,
    secure: false,
    user: 'me@proton.me',
    fromName: 'Lulu',
    fromEmail: 'me@proton.me',
    perDay: 5,
    enabled: true,
    password: 'app pass word',
  });
  await api.mailboxVerify({ region: 'us' });
  const lead = await leads.create({ name: 'Cafe One', channel: 'email', contact, city: 'Austin, TX', niche: 'cafe', language: 'en', url: '', notes });
  await leads.enqueue({ ids: [lead.id] });
  const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
  const task = await api.taskCreate({ agentId: letters.id, title: 'Письма США', brief: '' });
  const svc = new OutboxService(app.ctx, agentsService(app.ctx));
  svc.ingest(task.id, 'us', draft(lead.id), () => false);
  return { api, sent, svc, lead };
}

describe('the address of a letter (14.12)', () => {
  it('a webmaster’s box is swapped for the site’s info@ right before sending', async () => {
    const { api, sent, svc } = await setup('webmaster@example.com', 'адреса на сайте: info@example.com');
    const [item] = await api.outbox();
    expect(item!.to).toBe('webmaster@example.com');
    // the owner pressed «send now» for webmaster@: to another address it goes after his «yes» again (23.12)
    await expect(svc.send(item!.id)).rejects.toThrow(/адрес сменился/);
    expect(sent).toEqual([]);
    const held = (await api.outbox()).find((o) => o.id === item!.id)!;
    expect(held).toMatchObject({ status: 'held', to: 'info@example.com' });
    expect(held.issues.join(' ')).toContain('webmaster@example.com → info@example.com');
    await svc.send(item!.id);
    expect(sent.map((m) => m.to)).toEqual(['info@example.com']);
    expect((await api.outbox()).find((o) => o.id === item!.id)!.to).toBe('info@example.com');
  });

  it('a letter the trusted writer let go moves to the live address by itself, as before', async () => {
    const { api, sent, svc } = await setup('webmaster@example.com', 'адреса на сайте: info@example.com');
    const [item] = await api.outbox();
    svc.approve(item!.id, 'trust');
    app.ctx.db.prepare("UPDATE agent_outbox SET status = 'ready' WHERE id = ?").run(item!.id);
    await svc.send(item!.id, false);
    expect(sent.map((m) => m.to)).toEqual(['info@example.com']);
  });

  it('after a dead box the same letter waits, held, for the site’s other address and then goes there once', async () => {
    const { api, sent, svc, lead } = await setup('owner@example.com', 'адреса на сайте: cafeone@gmail.com');
    const [item] = await api.outbox();
    await svc.send(item!.id);
    expect(sent.map((m) => m.to)).toEqual(['owner@example.com']);

    const leads = leadsService(app.ctx);
    leads.addresses.deadAddress(lead.id, 'no longer valid');
    expect(await leads.addresses.recoverAddress(lead.id, 'автоответ «no longer valid»')).toBe('cafeone@gmail.com');
    const again = svc.resendToNewAddress(lead.id, 'owner@example.com', 'автоответ «no longer valid»');
    expect(again).not.toBeNull();
    // no second resend while one is open
    expect(svc.resendToNewAddress(lead.id, 'owner@example.com', 'x')).toBeNull();

    const held = (await api.outbox()).find((o) => o.id === again)!;
    expect(held.status).toBe('held');
    expect(held.to).toBe('cafeone@gmail.com');
    expect(held.issues.join(' ')).toContain('не дошло: owner@example.com');
    expect(held.error).toContain(RESEND_MARK);

    await api.outboxRelease({ id: again! });
    await svc.send(again!);
    expect(sent.map((m) => m.to)).toEqual(['owner@example.com', 'cafeone@gmail.com']);
    // and that was the one: even if this box dies too and the site has a third address, no third letter
    leads.update(lead.id, { notes: `${leads.get(lead.id).notes}\nадреса на сайте: hello@example.com` });
    leads.addresses.deadAddress(lead.id, 'not monitored');
    expect(await leads.addresses.recoverAddress(lead.id, 'x')).toBe('hello@example.com');
    expect(svc.resendToNewAddress(lead.id, 'cafeone@gmail.com', 'x')).toBeNull();
  });

  it('the reply reader does it by itself: an auto-reply «no longer valid» → the box is closed and the letter waits on the other address', async () => {
    const { api, svc, lead } = await setup('owner@example.com', 'адреса на сайте: cafeone@gmail.com');
    const [item] = await api.outbox();
    await svc.send(item!.id);
    const inbox = new InboxService(app.ctx, agentsService(app.ctx), () => []);
    const raw =
      'From: owner@example.com\r\nSubject: Automatic reply: A website for Cafe One\r\nContent-Type: text/plain\r\n\r\nThis email address is no longer valid. Please refer to our website contact information.';
    expect(await inbox.handle('us', { from: 'owner@example.com', subject: 'Automatic reply: A website for Cafe One', raw })).toBe(true);
    const after = leadsService(app.ctx).get(lead.id);
    expect(after.contact).toBe('cafeone@gmail.com');
    expect(after.notes).toContain('адрес заменён: owner@example.com → cafeone@gmail.com');
    const held = (await api.outbox()).find((o) => o.id === item!.id)!;
    expect(held).toMatchObject({ status: 'held', to: 'cafeone@gmail.com' });
  });
});
