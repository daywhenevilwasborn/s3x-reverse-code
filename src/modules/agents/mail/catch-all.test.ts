import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { OutboxService } from './outbox';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const FLAG = 'сервер принимает любой адрес (catch-all)';

describe('a catch-all server on the business’s own domain is no doubt about the address (23.12)', () => {
  it('flags only an address on a domain other than the site’s', async () => {
    app = createTestApp({ now: '2026-12-23T10:00:00', modules: ['agents', 'leads', 'templates'] });
    const api = app.client(agentsContract);
    const leads = app.client(leadsContract);
    const db = app.ctx.db;
    const own = await leads.create({ name: 'Vino', channel: 'email', contact: 'info@brindleworks.com', city: 'Austin, TX', niche: 'restaurant', language: 'en', url: 'https://brindleworks.com' });
    const other = await leads.create({ name: 'Brow', channel: 'email', contact: 'owner@brow-mail.net', city: 'Austin, TX', niche: 'beauty', language: 'en', url: 'https://finchhub.com' });
    for (const l of [own, other]) db.prepare("UPDATE leads SET email_state = 'risky', email_detail = ? WHERE id = ?").run(`accept-all: the server takes any address, so «OK» proves nothing`, l.id);
    await leads.enqueue({ ids: [own.id, other.id] });
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Письма США', brief: '' });
    const svc = new OutboxService(app.ctx, agentsService(app.ctx));
    const footer = `Lulu, madetobetouched / ul. Przykładowa 1, 00-001 Wrocław, Poland / If you'd rather not hear from me, reply "no" and I won't write again.`;
    const draft = (id: number, d: string) =>
      `## Лид #${id}: x\n**Канал:** email\n**Причина (из проверки):** x\n**Тема:** ${d} on a phone\n**Текст:** Hi, on a phone ${d} doesn't adapt to the screen. I'm Lulu, a web designer. I can fix it for $49, usually in 1–2 days. Want me to set it up?\n\n${footer}`;
    svc.ingest(task.id, 'us', draft(own.id, 'brindleworks.com'), () => false);
    svc.ingest(task.id, 'us', draft(other.id, 'finchhub.com'), () => false);
    const issues = (id: number) => (db.prepare('SELECT issues FROM agent_outbox WHERE lead_id = ?').get(id) as { issues: string }).issues;
    expect(issues(own.id)).not.toContain(FLAG);
    expect(issues(other.id)).toContain(FLAG);
  });
});
