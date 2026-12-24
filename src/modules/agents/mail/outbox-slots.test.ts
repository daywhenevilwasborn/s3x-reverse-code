import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { ownerHour } from '@shared/dates';
import { leadsContract } from '@modules/leads/contract';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { OutboxService } from './outbox';
import { sendSlotOf } from './send-window';
import { setMailerFactory } from './mailer';
import { lettersOf } from '../cardinal/letters-fate';

let app: TestApp;
afterEach(() => {
  setMailerFactory(null);
  app?.close();
});

const FOOTER = `Lulu, madetobetouched / ul. Przykładowa 1, 00-001 Wrocław, Poland / If you'd rather not hear from me, reply "no" and I won't write again.`;
const TEXT = "Hi, on a phone example.com doesn't adapt to the screen. I'm Lulu, a web designer. I can fix it for $49, usually in 1–2 days. Want me to set it up?";
const draft = (id: number) => `## Лид #${id}: Test\n**Канал:** email\n**Причина (из проверки):** x\n**Тема:** example.com on a phone\n**Текст:** ${TEXT}\n\n${FOOTER}`;

describe('the send-time test (14.12)', () => {
  it('knows the owner’s hour and the slot whatever the machine zone', () => {
    expect(ownerHour(new Date('2026-12-14T16:30:00Z'))).toBe(17);
    expect(sendSlotOf(new Date('2026-12-14T16:30:00Z'))).toBe('early');
    expect(sendSlotOf(new Date('2026-12-14T17:00:00Z'))).toBe('late');
  });

  it('sends half the US day before 18:00 Warsaw, even leads first, and the rest after, odd leads first', async () => {
    app = createTestApp({ now: '2026-10-15T14:00:00Z', modules: ['agents', 'leads', 'templates'] }); // Thu 16:00 Warsaw
    const api = app.client(agentsContract);
    const leads = app.client(leadsContract);
    const sent: { to: string }[] = [];
    setMailerFactory(() => ({ verify: async () => undefined, sendMail: async (m) => void sent.push(m) }));
    await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 4, enabled: true, password: 'x y z' });
    await api.mailboxVerify({ region: 'us' });
    await api.mailboxAuto({ region: 'us', on: true });
    const ids: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const l = await leads.create({ name: `Cafe ${i}`, channel: 'email', contact: `o${i}@example.com`, city: 'Austin, TX', niche: 'cafe', language: 'en', url: '' });
      ids.push(l.id);
    }
    await leads.enqueue({ ids });
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Письма США', brief: '' });
    agentsService(app.ctx).setTaskState(task.id, 'waiting', 'drafts');
    const svc = new OutboxService(app.ctx, agentsService(app.ctx));
    for (const id of ids) svc.ingest(task.id, 'us', draft(id), () => false);
    for (const o of await api.outbox()) await api.outboxRelease({ id: o.id });

    const leadOf = (to: string): number => ids[Number(/o(\d)@/.exec(to)![1])]!;
    for (let i = 0; i < 6; i += 1) {
      await svc.tick();
      app.clock.advanceMinutes(5);
    }
    // the early half: two of the day's four, both with an even lead id first
    expect(sent).toHaveLength(2);
    const evens = ids.filter((id) => id % 2 === 0).length;
    expect(sent.map((m) => leadOf(m.to) % 2 === 0).filter(Boolean)).toHaveLength(Math.min(2, evens));
    app.clock.set(new Date('2026-10-15T16:10:00Z')); // 18:10 Warsaw
    for (let i = 0; i < 6; i += 1) {
      await svc.tick();
      app.clock.advanceMinutes(5);
    }
    expect(sent).toHaveLength(4);

    const v = lettersOf(app.ctx.db).variants;
    expect(v.find((x) => x.axis === 'время' && x.label.startsWith('до'))?.sent).toBe(2);
    expect(v.find((x) => x.axis === 'время' && x.label.startsWith('после'))?.sent).toBe(2);
    expect(v.find((x) => x.axis === 'цена')).toMatchObject({ label: 'с ценой починки', sent: 4 });
  });

  it('sends the busiest site first, inside the same half of the test (22.12)', async () => {
    app = createTestApp({ now: '2026-10-15T16:10:00Z', modules: ['agents', 'leads', 'templates'] }); // Thu 18:10 Warsaw: odd leads first
    const api = app.client(agentsContract);
    const leads = app.client(leadsContract);
    const sent: { to: string }[] = [];
    setMailerFactory(() => ({ verify: async () => undefined, sendMail: async (m) => void sent.push(m) }));
    await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 4, enabled: true, password: 'x y z' });
    await api.mailboxVerify({ region: 'us' });
    await api.mailboxAuto({ region: 'us', on: true });
    const ids: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const l = await leads.create({ name: `Cafe ${i}`, channel: 'email', contact: `o${i}@example.com`, city: 'Austin, TX', niche: 'cafe', language: 'en', url: '' });
      ids.push(l.id);
    }
    // the last odd lead is the busy one: Google sees visits and it pays for ads
    const odd = ids.filter((id) => id % 2 === 1);
    const busy = odd.at(-1)!;
    app.ctx.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ problems: [], signals: { traffic: 'yes', googleAds: true, words: 300 } }), busy);
    await leads.enqueue({ ids });
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Письма США', brief: '' });
    agentsService(app.ctx).setTaskState(task.id, 'waiting', 'drafts');
    const svc = new OutboxService(app.ctx, agentsService(app.ctx));
    for (const id of ids) svc.ingest(task.id, 'us', draft(id), () => false);
    for (const o of await api.outbox()) await api.outboxRelease({ id: o.id });
    await svc.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(`o${ids.indexOf(busy)}@example.com`);
  });
});
