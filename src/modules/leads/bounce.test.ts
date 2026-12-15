import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { templatesContract } from '@modules/templates/contract';
import { leadsContract } from './contract';
import { leadsFromCsv } from './csv';
import { leadsService } from './main';

let app: TestApp;
afterEach(() => app?.close());

const boot = () => {
  app = createTestApp({ now: '2026-10-20T10:00:00', modules: ['leads', 'templates'] });
  return { leads: app.client(leadsContract), templates: app.client(templatesContract) };
};

describe('bounces and opt-outs', () => {
  it('a dead mailbox closes the address for good, and the same sheet cannot bring it back', async () => {
    const { leads } = boot();
    const lead = await leads.create({ name: 'Ghost Bakery', channel: 'email', contact: 'ghost@example.com  +1-555-0100', status: 'queued' });
    const bounce = `<ghost@example.com>: host mx.example.com said:\n 550 5.1.1 The email account does not exist\nFinal-Recipient: rfc822; ghost@example.com`;
    const result = await leads.bounce({ text: bounce });
    expect(result.reason).toBe('no_user');
    expect(result.lead).toMatchObject({ id: lead.id, status: 'paused', doNotContact: true, emailState: 'bad' });
    expect(result.lead.notes).toContain('такого ящика нет');

    // never offered, never enqueued, never marked sent
    expect(await leads.enqueue({ ids: [lead.id] })).toBe(0);
    await expect(leads.markSent({ leadId: lead.id, kind: 'initial' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await leads.next()).status).toBe('empty');

    // the same address comes back in a sheet: it arrives already closed
    const sheet = ['name,channel,contact', 'Ghost Bakery 2,email,ghost@example.com', ''].join('\n');
    const report = leadsService(app.ctx).importer.importParsed(leadsFromCsv(sheet), 'again.csv');
    expect(report.imported).toBe(1);
    const again = (await leads.list({ q: 'Ghost Bakery 2' })).items[0]!;
    expect(again).toMatchObject({ status: 'paused', doNotContact: true });
  });

  it('a spam-filter bounce only pauses the lead; the address stays usable', async () => {
    const { leads } = boot();
    const lead = await leads.create({ name: 'Florist', channel: 'email', contact: 'sales@florist.example', status: 'sent' });
    const result = await leads.bounce({ leadId: lead.id, reason: 'spam_filter' });
    expect(result.lead).toMatchObject({ status: 'paused', doNotContact: false, emailState: 'blocked', nextFollowUpOn: null });
  });

  it('a bounce for an address that is not in the base says so', async () => {
    const { leads } = boot();
    await expect(leads.bounce({ text: 'Final-Recipient: rfc822; nobody@nowhere.example\n550 5.1.1 user unknown' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('"no" closes the lead and keeps it closed', async () => {
    const { leads } = boot();
    const lead = await leads.create({ name: 'Cafe', channel: 'email', contact: 'hi@cafe.example', status: 'sent' });
    const closed = await leads.optOut({ id: lead.id });
    expect(closed).toMatchObject({ status: 'lost', doNotContact: true, nextFollowUpOn: null });
    expect(closed.notes).toContain('«no»');
    expect(await leads.enqueue({ ids: [lead.id] })).toBe(0);
  });

  it('changing the contact resets what a check said about the old address', async () => {
    const { leads } = boot();
    const lead = await leads.create({ name: 'Shop', channel: 'email', contact: 'old@shop.example', status: 'queued' });
    await leads.bounce({ leadId: lead.id, reason: 'mailbox_full' });
    expect((await leads.get({ id: lead.id })).lead.emailState).toBe('risky');
    await leads.update({ id: lead.id, patch: { contact: 'new@shop.example' } });
    expect((await leads.get({ id: lead.id })).lead.emailState).toBe('unknown');
  });
});

describe('e-mail templates', () => {
  it('splits the subject from the body and fills {finding} and {footer}', async () => {
    const { leads, templates } = boot();
    app.ctx.settings.update('outreach', { footer: 'Lulu\nStreet 1, Town' });
    await templates.save({
      name: 'e-mail',
      purpose: 'initial',
      language: 'en',
      channel: 'email',
      notes: '',
      variants: [{ label: 'a', body: 'Subject: A site for {name}?\n\nHi,\n\nI noticed {finding}.\n\n{footer}' }],
    });
    const lead = await leads.create({ name: 'Baker', channel: 'email', language: 'en', contact: 'b@baker.example', notes: 'finding: your site shows a warning', status: 'queued' });
    const next = await leads.next();
    expect(next.lead?.id).toBe(lead.id);
    expect(next.compose?.subject).toBe('A site for Baker?');
    expect(next.compose?.text.startsWith('Hi,')).toBe(true);
    expect(next.compose?.text).toContain('I noticed your site shows a warning.');
    expect(next.compose?.text).toContain('Street 1, Town');
    expect(next.compose?.missing).toEqual([]);
  });
});
