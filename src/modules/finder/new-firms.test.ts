import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { finderService } from './main';
import { firmsFolder, importFirms, lookAtFirms, nextLook } from './new-firms';
import { domainGuesses, pageIsFirm, parseCorp, plainName, screenFirm, stateDate, type CorpRecord } from './sunbiz';

let app: TestApp;
afterEach(() => app?.close());

/** A made-up record in the state's fixed-width layout (only the fields used). */
function line(o: { number: string; name: string; status?: string; type?: string; address?: string; city?: string; state?: string; date?: string; agentType?: string; agentAddress?: string; zip?: string }): string {
  const buf = Array.from({ length: 1440 }, () => ' ');
  const put = (start: number, len: number, v: string) => {
    for (let i = 0; i < Math.min(len, v.length); i++) buf[start - 1 + i] = v[i]!;
  };
  put(1, 12, o.number);
  put(13, 192, o.name);
  put(205, 1, o.status ?? 'A');
  put(206, 15, o.type ?? 'FLAL');
  put(221, 42, o.address ?? '100 MADE UP ST');
  put(305, 28, o.city ?? 'TAMPA');
  put(333, 2, o.state ?? 'FL');
  put(335, 10, o.zip ?? '33601');
  put(473, 8, o.date ?? '12102026');
  put(545, 42, 'MADE UP AGENT');
  put(587, 1, o.agentType ?? 'P');
  put(588, 42, o.agentAddress ?? '9 OTHER RD');
  return buf.join('');
}

const rec = (o: Parameters<typeof line>[0]): CorpRecord => parseCorp(line(o))!;

describe('new firms: the state file, read and screened', () => {
  it('reads the fixed-width record and both date spellings', () => {
    expect(rec({ number: 'L26000000001', name: 'SUNNY PAWS GROOMING LLC' })).toMatchObject({ number: 'L26000000001', name: 'SUNNY PAWS GROOMING LLC', status: 'A', type: 'FLAL', city: 'TAMPA', state: 'FL', fileDate: '2026-12-10' });
    expect(stateDate('20261210')).toBe('2026-12-10');
    expect(stateDate('bad')).toBe('');
    expect(parseCorp('too short')).toBeNull();
  });

  it('keeps shop-like new firms of the niches and says why the rest are not', () => {
    expect(screenFirm(rec({ number: '1', name: 'SUNNY PAWS GROOMING LLC' })).firm?.niche.id).toBe('grooming');
    // the real daily files leave the state blank: a Florida ZIP says it is Florida, another one does not
    expect(screenFirm(rec({ number: '1b', name: 'SUNNY PAWS GROOMING LLC', state: '' })).firm?.niche.id).toBe('grooming');
    expect(screenFirm(rec({ number: '1c', name: 'SUNNY PAWS GROOMING LLC', state: '', zip: '30301' })).why).toBe('адрес не во Флориде');
    expect(screenFirm(rec({ number: '2', name: 'LUXE NAILS SERVICES LLC' })).firm?.niche.id).toBe('beauty');
    expect(screenFirm(rec({ number: '3', name: 'GULF COAST HOLDINGS LLC' })).why).toBe('холдинг/инвестиции/услуги вообще');
    expect(screenFirm(rec({ number: '4', name: 'SUNNY PAWS GROOMING LLC', status: 'I' })).why).toBe('не активна');
    expect(screenFirm(rec({ number: '5', name: 'SUNNY PAWS GROOMING LLC', type: 'FORL' })).why).toBe('вид FORL');
    expect(screenFirm(rec({ number: '6', name: 'SUNNY PAWS GROOMING LLC', address: 'P.O. BOX 12' })).why).toBe('абонентский ящик');
    expect(screenFirm(rec({ number: '7', name: 'SUNNY PAWS GROOMING LLC', agentType: 'C', address: '9 OTHER RD', agentAddress: '9 OTHER RD' })).why).toBe('только адрес агента');
    expect(screenFirm(rec({ number: '8', name: '1200 OCEAN DR LLC' })).why).toBe('имя-адрес');
  });

  it('guesses the domains and knows the firm\'s own page from a parked one', () => {
    expect(plainName('SUNNY PAWS GROOMING, LLC')).toBe('Sunny Paws Grooming');
    expect(domainGuesses('SUNNY PAWS GROOMING LLC')).toEqual(['sunnypawsgrooming.com', 'sunny-paws-grooming.com', 'sunnypaws.com']);
    const firm = { name: 'SUNNY PAWS GROOMING LLC', city: 'Tampa' };
    expect(pageIsFirm('Sunny Paws Grooming — dog spa in Tampa, FL 33601. Book now', firm)).toBe(true);
    expect(pageIsFirm('Sunny Paws Grooming in Columbus, Ohio', firm)).toBe(false);
    expect(pageIsFirm('sunnypawsgrooming.com — this domain is for sale. Florida', firm)).toBe(false);
  });

  it('looks again after 1, 3 and 6 weeks, then lets go', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    expect(nextLook('2026-12-10', 1, now)).toBe('2026-12-17T00:00:00.000Z');
    expect(nextLook('2026-12-10', 3, now)).toBe('2027-01-21T00:00:00.000Z');
    expect(nextLook('2026-12-10', 4, now)).toBeNull();
  });
});

describe('new firms: from the folder to a lead, and back', () => {
  it('reads a file once, makes a lead from a found site, and the undo removes the untouched lead', async () => {
    app = createTestApp({ now: '2026-12-12T10:00:00' });
    const dir = firmsFolder(app.ctx);
    mkdirSync(dir, { recursive: true });
    const lines = [
      line({ number: 'L1', name: 'SUNNY PAWS GROOMING LLC' }),
      line({ number: 'L2', name: 'GULF COAST HOLDINGS LLC' }),
      line({ number: 'L3', name: 'OLD BARBER CO LLC', date: '01102026' }), // not new
    ];
    writeFileSync(join(dir, '20261210c.txt'), lines.join('\n'), 'latin1');
    expect(importFirms(app.ctx)).toBe(1);
    expect(importFirms(app.ctx)).toBe(0); // read once

    app.http.handler = (url) =>
      url.startsWith('https://sunnypawsgrooming.com')
        ? new Response('<html><body><h1>Sunny Paws Grooming</h1><p>Dog spa in Tampa, FL 33601</p><a href="mailto:hello@sunnypawsgrooming.com">mail</a></body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
        : new Response('', { status: 404 });
    expect(await lookAtFirms(app.ctx, finderService(app.ctx))).toBe(1);
    const lead = app.ctx.db.prepare('SELECT id, name, city, url, notes FROM leads').get() as { id: number; name: string; city: string; url: string; notes: string };
    expect(lead).toMatchObject({ name: 'Sunny Paws Grooming', city: 'Tampa, FL', url: 'https://sunnypawsgrooming.com' });
    expect(lead.notes).toContain('новая фирма FL');

    expect(app.ctx.actions.undoMechanic('mech.firms.')).toEqual({ undone: 1, failed: 0 });
    expect(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM leads').get()).toEqual({ n: 0 });
    expect(app.ctx.db.prepare('SELECT status FROM finder_new_firms').get()).toEqual({ status: 'undone' });
  });

  it('is off with its switch', async () => {
    app = createTestApp();
    app.ctx.settings.update('reverse', { mechanics: { painLadder: true, launchRead: true, newFirms: false } });
    const { newFirmsPass } = await import('./new-firms');
    expect(await newFirmsPass(app.ctx, finderService(app.ctx))).toBe(0);
  });
});
