import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { chooseMail } from '@modules/finder/service';
import type { EmailState } from '@shared/email';
import { leadsContract } from './contract';
import { LeadsService } from './service';

let app: TestApp;
afterEach(() => app?.close());

/** a mail server that knows which boxes are dead */
const checkerWith = (dead: string[]) => async (address: string) =>
  dead.includes(address) ? { state: 'bad' as EmailState, detail: '550 5.1.1 no such user' } : { state: 'unknown' as EmailState, detail: 'network refused' };

async function boot(contact: string, notes: string, dead: string[] = []) {
  app = createTestApp({ now: '2026-12-14T10:00:00', modules: ['leads', 'templates'] });
  const leads = app.client(leadsContract);
  const lead = await leads.create({ name: 'Harborlight', channel: 'email', contact, url: 'http://www.harborlight-oakland.com/', notes, status: 'queued' });
  return { lead, svc: new LeadsService(app.ctx, checkerWith(dead)) };
}

describe('which address the letter goes to (14.12)', () => {
  it('the finder takes the site’s own best address over an old map tag, and keeps the rest as spares', () => {
    expect(chooseMail('contact@oldmilltavern.com', ['info@maplestreet.com'], 'https://maplestreet.com')).toEqual({ email: 'info@maplestreet.com', spares: [] });
    expect(chooseMail('hello@cafe.com', ['info@cafe.com', 'hello@cafe.com'], 'https://cafe.com')).toEqual({
      email: 'hello@cafe.com',
      spares: ['info@cafe.com'],
    });
    expect(chooseMail('owner@gmail.com', [], 'https://cafe.com')).toEqual({ email: 'owner@gmail.com', spares: [] });
    expect(chooseMail('', ['info@cafe.com', 'cafe@gmail.com'], 'https://cafe.com')).toEqual({ email: 'info@cafe.com', spares: ['cafe@gmail.com'] });
  });

  it('a webmaster’s box gives way to one a person reads before the letter goes', async () => {
    const { lead, svc } = await boot(
      'webmaster@harborlight-oakland.com  +1-510-555-0152',
      'адреса на сайте: info@harborlight-oakland.com  sales@harborlight-oakland.com',
    );
    const r = await svc.addresses.confirmAddress(lead.id);
    expect(r).toMatchObject({ ok: true, address: 'info@harborlight-oakland.com', switched: 'webmaster@harborlight-oakland.com' });
    const after = svc.get(lead.id);
    expect(after.contact).toBe('info@harborlight-oakland.com  +1-510-555-0152');
    expect(after.notes).toContain('адрес заменён: webmaster@harborlight-oakland.com → info@harborlight-oakland.com');
    expect(after.notes).toContain('адреса на сайте: sales@harborlight-oakland.com');
  });

  it('a dead address moves to the next live one; with none left the letter does not go', async () => {
    const { lead, svc } = await boot('info@velvetloomrugs.com', 'адреса на сайте: old@velvetloomrugs.com  velvetloomrugs@gmail.com', [
      'info@velvetloomrugs.com',
      'old@velvetloomrugs.com',
    ]);
    const r = await svc.addresses.confirmAddress(lead.id);
    expect(r).toMatchObject({ ok: true, address: 'velvetloomrugs@gmail.com', switched: 'info@velvetloomrugs.com' });
    expect(svc.addresses.isSuppressed('info@velvetloomrugs.com')).toBe(true);

    const gone = await app
      .client(leadsContract)
      .create({
        name: 'Nowhere Bakery',
        channel: 'email',
        contact: 'gone@nowhere-bakery.com',
        url: 'https://nowhere-bakery.com',
        notes: 'адреса на сайте: —',
        status: 'queued',
      });
    const none = await new LeadsService(app.ctx, checkerWith(['gone@nowhere-bakery.com'])).addresses.confirmAddress(gone.id);
    expect(none.ok).toBe(false);
    expect(none.reason).toContain('других живых адресов на сайте нет');
  });

  it('after a bounce the lead moves to the site’s other address and is open for the one letter again', async () => {
    const { lead, svc } = await boot('webmaster@harborlight-oakland.com', 'адреса на сайте: info@harborlight-oakland.com');
    svc.addresses.bounce({ leadId: lead.id, reason: 'no_user' });
    expect(svc.get(lead.id)).toMatchObject({ doNotContact: true, emailState: 'bad' });
    expect(await svc.addresses.recoverAddress(lead.id, 'ящика нет')).toBe('info@harborlight-oakland.com');
    const after = svc.get(lead.id);
    expect(after).toMatchObject({ doNotContact: false, status: 'paused', emailState: 'unknown' });
    expect(after.contact).toBe('info@harborlight-oakland.com');
    expect(svc.addresses.isSuppressed('webmaster@harborlight-oakland.com')).toBe(true);
  });

  it('an auto-reply «no longer valid» closes the box, not the business', async () => {
    const { lead, svc } = await boot('info@velvetloomrugs.com', '');
    const after = svc.addresses.deadAddress(lead.id, 'no longer valid');
    expect(after).toMatchObject({ emailState: 'bad', doNotContact: false });
    expect(svc.addresses.isSuppressed('info@velvetloomrugs.com')).toBe(true);
  });
});
