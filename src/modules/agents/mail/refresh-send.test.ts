import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { leadsService } from '@modules/leads/api';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { OutboxService } from './outbox';
import { setMailerFactory } from './mailer';

let app: TestApp | null = null;
afterEach(() => {
  setMailerFactory(null);
  app?.close();
  app = null;
});

describe('a letter goes with today’s figures (23.12)', () => {
  it('the last look before sending puts in the fresh PageSpeed numbers, and the queue keeps what went', async () => {
    app = createTestApp({ now: '2026-10-15T14:00:00Z', modules: ['agents', 'leads', 'templates'] }); // Thu 16:00 Warsaw
    const api = app.client(agentsContract);
    const leads = app.client(leadsContract);
    const sent: { text: string }[] = [];
    setMailerFactory(() => ({ verify: async () => undefined, sendMail: async (m) => void sent.push(m as { text: string }) }));
    await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 4, enabled: true, password: 'x y z' });
    await api.mailboxVerify({ region: 'us' });
    await api.mailboxAuto({ region: 'us', on: true });
    const lead = await leads.create({ name: 'Cafe', channel: 'email', contact: 'o1@example.com', city: 'Austin, TX', niche: 'cafe', language: 'en', url: 'https://cafe.example' });
    await leads.enqueue({ ids: [lead.id] });
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Письма США', brief: '' });
    agentsService(app.ctx).setTaskState(task.id, 'waiting', 'drafts');
    const svc = new OutboxService(app.ctx, agentsService(app.ctx));
    const text = (sec: string, score: number) =>
      `Hi, on a typical mobile connection the main content of cafe.example takes about ${sec} seconds to appear, and Google's phone test (PageSpeed) gives the site ${score} out of 100. I'm Lulu, a web designer. I can fix it for $149, usually in 1–2 days. Want me to set it up?`;
    const footer = `Lulu, madetobetouched / ul. Przykładowa 1, 00-001 Wrocław, Poland / If you'd rather not hear from me, reply "no" and I won't write again.`;
    svc.ingest(task.id, 'us', `## Лид #${lead.id}: Cafe\n**Канал:** email\n**Причина (из проверки):** x\n**Тема:** cafe.example on a phone\n**Текст:** ${text('8.1', 34)}\n\n${footer}`, () => false);
    for (const o of await api.outbox()) await api.outboxRelease({ id: o.id });
    vi.spyOn(leadsService(app.ctx).site, 'recheckBeforeSend').mockImplementation(async (_id, body) => ({ ok: true, reason: '', checked: 'факты подтверждены', body: body.replace('8.1 seconds', '12.1 seconds').replace('34 out of', '38 out of') }));
    vi.spyOn(leadsService(app.ctx).addresses, 'confirmAddress').mockResolvedValue({ ok: true, reason: '', address: 'o1@example.com' } as never);

    await svc.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('takes about 12.1 seconds to appear');
    expect(sent[0]!.text).toContain('gives the site 38 out of 100');
    const kept = app.ctx.db.prepare("SELECT body FROM agent_outbox WHERE status = 'sent'").get() as { body: string };
    expect(kept.body).toContain('12.1 seconds');
  });
});
