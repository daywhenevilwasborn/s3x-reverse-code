import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { leadsService } from '@modules/leads/main';
import { todayContract } from '@modules/today/contract';
import { autoHeaders, contactsIn, isAutoReply, offerLine, pickSecond, secondChannelMessage } from './autoreply';
import { classify } from './inbox';

let app: TestApp;
afterEach(() => app?.close());

const AUTO_TEXT =
  "Thank you for your email! Email is not the best way to reach us, please give us a call at the shop 206.555.0157 or message us on Facebook: facebook.com/sweetshop.example. We don't check this inbox often.";

describe('auto-replies', () => {
  it('are told apart from answers by the whole subject, the headers and the usual wording', () => {
    expect(isAutoReply({ subject: 'please call our shop (automatic response) Re: Ordering cakes on shop.example', text: 'x' })).toBe(true);
    expect(isAutoReply({ subject: 'Automatic reply: Booking', text: 'I am away' })).toBe(true);
    expect(isAutoReply({ subject: 'Out of Office: hello', text: '' })).toBe(true);
    expect(isAutoReply({ subject: 'Odpowiedź automatyczna: oferta', text: '' })).toBe(true);
    expect(isAutoReply({ subject: 'Re: Booking', text: 'This is an automated response, we will get back to you.' })).toBe(true);
    expect(isAutoReply({ subject: 'Re: Booking', text: 'Sounds good, how much?' })).toBe(false);
    expect(isAutoReply({ subject: 'Re: auto repair site', text: 'Tell me more' })).toBe(false);

    expect(autoHeaders('From: a@b.example\r\nAuto-Submitted: auto-replied\r\nSubject: Re: x\r\n\r\nbody')).toBe(true);
    expect(autoHeaders('From: a@b.example\r\nAuto-Submitted: no\r\nSubject: Re: x\r\n\r\nbody')).toBe(false);
    expect(autoHeaders('From: a@b.example\r\nX-Autoreply: yes\r\n\r\nbody')).toBe(true);
    expect(autoHeaders('From: a@b.example\r\nPrecedence: auto_reply\r\n\r\nbody')).toBe(true);
    expect(autoHeaders('From: a@b.example\r\nSubject: Re: x\r\n\r\nAuto-Submitted: auto-replied')).toBe(false);

    expect(classify({ from: 'owner@shop.example', subject: 'please call our shop (automatic response) Re: x', text: AUTO_TEXT })).toBe('autoreply');
    // an auto-reply that happens to start with "No" is still not an opt-out
    expect(classify({ from: 'owner@shop.example', subject: 'Automatic reply: x', text: 'No one is in the office' })).toBe('autoreply');
  });

  it('give the other channels they name; a phone is noted but never picked', () => {
    const found = contactsIn(AUTO_TEXT, { emails: ['owner@shop.example'] });
    expect(found).toEqual([
      { channel: 'facebook', value: 'https://facebook.com/sweetshop.example' },
      { channel: 'phone', value: '206.555.0157' },
    ]);
    expect(pickSecond(found)).toEqual({ channel: 'facebook', value: 'https://facebook.com/sweetshop.example' });
    expect(pickSecond([{ channel: 'phone', value: '206.555.0157' }])).toBeNull();
    expect(contactsIn('Write to orders@shop.example or owner@shop.example, noreply@shop.example', { emails: ['owner@shop.example'] })).toEqual([{ channel: 'email', value: 'orders@shop.example' }]);
    expect(contactsIn('see https://www.instagram.com/sweetshop_ex/ and facebook.com/sharer/x')).toEqual([{ channel: 'instagram', value: 'https://www.instagram.com/sweetshop_ex/' }]);
  });

  it('the second-channel message says we wrote by e-mail and got an automatic reply', () => {
    const en = secondChannelMessage({ language: 'en', name: 'Sweet Shop', channel: 'facebook', offer: 'an order form for your cakes on your current site, $129.', sentOn: '2026-11-03' });
    expect(en).toContain('I emailed you on 2026-11-03 and got an automatic reply');
    expect(en).toContain('on Facebook');
    expect(en).toContain('Short version: an order form');
    expect(en.endsWith('Lulu')).toBe(true);
    const pl = secondChannelMessage({ language: 'pl', name: 'Salon', channel: 'instagram', offer: '', sentOn: null });
    expect(pl).toContain('automatyczna odpowiedź');
    expect(pl).toContain('na Instagramie');
    expect(pl).not.toMatch(/pisałem|pisałam/i);
    expect(offerLine('Ordering cakes on shop.example', 'Hi there,\n\nI can add an order form with your cakes and prices to your current site for $129.\n\nLulu')).toBe(
      'I can add an order form with your cakes and prices to your current site for $129.',
    );
    expect(offerLine('Re: Ordering cakes', 'Hi')).toBe('Ordering cakes');
    // Polish offers: «mogę» and «zł» were never found until 11.12 (a JS word boundary does not hold after «ę» or «ł»)
    expect(offerLine('Strona', 'Dzień dobry,\n\nWidziałam, że strona nie działa na telefonie. Mogę ją poprawić w 2 dni.\n\nLulu')).toBe('Mogę ją poprawić w 2 dni.');
    expect(offerLine('Strona', 'Dzień dobry,\n\nNowa strona z cennikiem kosztuje 900 zł i jest gotowa w tydzień.\n\nLulu')).toBe('Nowa strona z cennikiem kosztuje 900 zł i jest gotowa w tydzień.');
    const letter =
      "Hi, I'm Lulu, a web designer. shop.example has a clear price list, but there's no way to order a cake on it. I can set up online ordering on your current site for $129, usually done in 1–2 days. Want me to do it?\n\nLulu, studio.example\nhttps://studio.example\nul. Example 1, Wrocław\n\nIf you'd rather not hear from me, reply \"no\".";
    expect(offerLine('Ordering cakes', letter)).toBe('I can set up online ordering on your current site for $129, usually done in 1–2 days.');
  });

  it('keep the lead open, show the second channel on «Сегодня», and the send counts against that channel', async () => {
    app = createTestApp({ now: '2026-11-04T10:00:00', modules: ['leads', 'templates', 'today'] });
    const leads = app.client(leadsContract);
    const today = app.client(todayContract);
    const lead = await leads.create({ name: 'Sweet Shop', channel: 'email', contact: 'owner@shop.example', status: 'sent', language: 'en' });
    const svc = leadsService(app.ctx);

    const r = svc.autoReply(lead.id, { snippet: AUTO_TEXT, second: { channel: 'facebook', value: 'https://facebook.com/sweetshop.example' }, phones: ['206.555.0157'] });
    expect(r.second).toBe('facebook');
    expect(r.lead).toMatchObject({ status: 'sent', altChannel: 'facebook', altContact: 'https://facebook.com/sweetshop.example', altSentAt: null });
    expect(r.lead.autoReplyAt).not.toBeNull();
    expect(r.lead.notes).toContain('автоответ [2026-11-04]');
    expect(r.lead.notes).toContain('телефон из автоответа: 206.555.0157');

    const d = await today.get();
    expect(d.secondChannel).toHaveLength(1);
    expect(d.secondChannel[0]).toMatchObject({ id: lead.id, channel: 'facebook' });
    expect(d.secondChannel[0]!.text).toContain('got an automatic reply');

    const sent = await leads.secondSent({ id: lead.id });
    expect(sent.altSentAt).not.toBeNull();
    expect(sent.status).toBe('sent');
    expect((await today.get()).secondChannel).toHaveLength(0);
    await expect(leads.secondSent({ id: lead.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    const fb = (await leads.outreach()).meters.find((m) => m.channel === 'facebook')!;
    expect(fb.sent).toBe(1);
  });

  it('a second channel that is already a lead of its own is not offered twice', async () => {
    app = createTestApp({ now: '2026-11-04T10:00:00', modules: ['leads'] });
    const leads = app.client(leadsContract);
    const fbLead = await leads.create({ name: 'Sweet Shop FB', channel: 'facebook', url: 'https://www.facebook.com/sweetshop.example/' });
    const lead = await leads.create({ name: 'Sweet Shop', channel: 'email', contact: 'owner@shop.example', status: 'sent' });
    const r = leadsService(app.ctx).autoReply(lead.id, { snippet: 'auto', second: { channel: 'facebook', value: 'https://facebook.com/sweetshop.example' }, phones: [] });
    expect(r).toMatchObject({ second: '', duplicateOf: fbLead.id });
    expect(r.lead.altChannel).toBe('');
    expect(r.lead.notes).toContain(`уже есть отдельным лидом #${fbLead.id}`);
  });
});
