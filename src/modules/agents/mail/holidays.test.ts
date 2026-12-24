import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { OutboxService } from './outbox';
import { setMailerFactory } from './mailer';
import { dayMonth, easterOf, holidayOf, holidayResume, inWindow, sendDaysBetween, windowNow } from './send-window';

let app: TestApp | null = null;
afterEach(() => {
  setMailerFactory(null);
  app?.close();
  app = null;
});

// 16:00 Warsaw on the day: inside both windows' hours
const at = (day: string): Date => new Date(`${day}T15:00:00Z`);

describe('quiet days: no letter on a holiday (23.12)', () => {
  it('knows the end of the year in both regions', () => {
    for (const day of ['2026-12-24', '2026-12-25', '2026-12-28', '2026-12-31', '2027-01-01']) {
      expect(holidayOf('us', at(day))).toBe('конец года');
      expect(holidayOf('pl', at(day))).toBe('конец года');
    }
    expect(holidayOf('us', at('2026-12-23'))).toBeNull();
    expect(holidayOf('us', at('2027-01-04'))).toBeNull();
    // 2023: the 1st of January was a Sunday, the US kept it on Monday the 2nd
    expect(holidayOf('us', at('2023-01-02'))).toBe('конец года');
  });

  it('knows the days US small businesses close, a weekend holiday kept on the nearest weekday', () => {
    expect(holidayOf('us', at('2026-07-03'))).toBe('День независимости'); // the 4th is a Saturday
    expect(holidayOf('us', at('2027-07-05'))).toBe('День независимости'); // the 4th is a Sunday
    expect(holidayOf('us', at('2026-05-25'))).toBe('Memorial Day');
    expect(holidayOf('us', at('2026-05-18'))).toBeNull();
    expect(holidayOf('us', at('2026-09-07'))).toBe('Labor Day');
    expect(holidayOf('us', at('2026-11-26'))).toBe('День благодарения');
    expect(holidayOf('us', at('2026-11-27'))).toBe('День благодарения');
    expect(holidayOf('us', at('2026-11-11'))).toBeNull(); // Veterans Day: shops are open
    expect(holidayOf('us', at('2026-04-06'))).toBeNull(); // Easter Monday is Polish
  });

  it('knows the Polish ones, Easter included', () => {
    expect(easterOf(2026)).toEqual({ m: 4, d: 5 });
    expect(easterOf(2027)).toEqual({ m: 3, d: 28 });
    expect(easterOf(2024)).toEqual({ m: 3, d: 31 });
    expect(holidayOf('pl', at('2026-04-06'))).toBe('Пасха');
    expect(holidayOf('pl', at('2026-06-04'))).toBe('Божье Тело');
    expect(holidayOf('pl', at('2027-01-06'))).toBe('Трёх королей');
    expect(holidayOf('pl', at('2026-05-01'))).toBe('майские');
    expect(holidayOf('pl', at('2026-11-11'))).toBe('праздник');
    expect(holidayOf('pl', at('2026-11-26'))).toBeNull(); // Thanksgiving is American
  });

  it('closes the window on a quiet day only while the mechanic is on, and says when letters go again', () => {
    expect(inWindow('us', at('2026-12-24'))).toBe(true);
    expect(inWindow('us', at('2026-12-24'), true)).toBe(false);
    expect(inWindow('us', at('2026-12-23'), true)).toBe(true);
    const resume = holidayResume('us', at('2026-12-24'))!;
    expect(dayMonth(resume)).toBe('4 янв'); // the 1st is a Friday, then a weekend
    expect(windowNow('us', at('2026-12-24'), true)).toBe('праздники: письма снова с 4 янв');
    expect(windowNow('us', at('2026-12-24'), false)).toBe('пн–пт, 15:00–22:00 по Варшаве');
    expect(holidayResume('us', at('2026-12-23'))).toBeNull();
    // from the last letter on the 23rd to the 5th of January only two days could have sent
    expect(sendDaysBetween('us', at('2026-12-23'), at('2027-01-05'), true)).toBe(2);
    expect(sendDaysBetween('us', at('2026-12-23'), at('2027-01-05'), false)).toBe(9);
  });

  it('the autosender waits through the holidays and sends on the first working day', async () => {
    app = createTestApp({ now: '2026-12-24T15:00:00Z', modules: ['agents', 'leads', 'templates'] });
    const api = app.client(agentsContract);
    const leads = app.client(leadsContract);
    const sent: { to: string }[] = [];
    setMailerFactory(() => ({ verify: async () => undefined, sendMail: async (m) => void sent.push(m) }));
    await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 4, enabled: true, password: 'x y z' });
    await api.mailboxVerify({ region: 'us' });
    await api.mailboxAuto({ region: 'us', on: true });
    const lead = await leads.create({ name: 'Cafe', channel: 'email', contact: 'o1@example.com', city: 'Austin, TX', niche: 'cafe', language: 'en', url: '' });
    await leads.enqueue({ ids: [lead.id] });
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Письма США', brief: '' });
    agentsService(app.ctx).setTaskState(task.id, 'waiting', 'drafts');
    const svc = new OutboxService(app.ctx, agentsService(app.ctx));
    const text = "Hi, on a phone example.com doesn't adapt to the screen. I'm Lulu, a web designer. I can fix it for $49, usually in 1–2 days. Want me to set it up?";
    const footer = `Lulu, madetobetouched / ul. Przykładowa 1, 00-001 Wrocław, Poland / If you'd rather not hear from me, reply "no" and I won't write again.`;
    svc.ingest(task.id, 'us', `## Лид #${lead.id}: Cafe\n**Канал:** email\n**Причина (из проверки):** x\n**Тема:** example.com on a phone\n**Текст:** ${text}\n\n${footer}`, () => false);
    for (const o of await api.outbox()) await api.outboxRelease({ id: o.id });

    await svc.tick();
    expect(sent).toHaveLength(0);
    expect((await api.mailboxes()).find((b) => b.id === 'us')?.window).toBe('праздники: письма снова с 4 янв');

    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, holidays: false } });
    expect((await api.mailboxes()).find((b) => b.id === 'us')?.window).toBe('пн–пт, 15:00–22:00 по Варшаве');
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, holidays: true } });

    app.clock.set(new Date('2027-01-04T15:00:00Z'));
    await svc.tick();
    expect(sent).toHaveLength(1);
  });
});
