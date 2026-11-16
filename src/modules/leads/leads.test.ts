import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { actionsContract } from '@shared/contracts/core';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { runReminderTick } from '@main/scheduler';
import { templatesContract } from '@modules/templates/contract';
import { leadsContract } from './contract';
import { leadsFromCsv } from './csv';
import { decodeTextFile } from './encoding';

let app: TestApp;
afterEach(() => app?.close());

const boot = (now = '2026-10-15T10:00:00') => {
  app = createTestApp({ now, modules: ['leads', 'templates'] });
  return { leads: app.client(leadsContract), templates: app.client(templatesContract) };
};

describe('leads module', () => {
  it('seeds the three example templates on first start', async () => {
    const { templates } = boot();
    const list = await templates.list();
    expect(list).toHaveLength(3);
    expect(list.every((t) => t.variants.length >= 2)).toBe(true);
    expect(new Set(list.map((t) => t.language))).toEqual(new Set(['pl', 'en']));
  });

  it('does CRUD with Unicode-aware search and validated input', async () => {
    const { leads } = boot();
    const lead = await leads.create({ name: 'Студия «Линия»', channel: 'instagram', city: 'Warszawa', niche: 'маникюр' });
    expect(lead.status).toBe('new');
    expect((await leads.list({ q: 'ЛИНИЯ' })).total).toBe(1);
    expect((await leads.list({ q: 'warsz' })).items[0]?.id).toBe(lead.id);
    const updated = await leads.update({ id: lead.id, patch: { notes: 'созвон в пятницу', status: 'replied' } });
    expect(updated.notes).toBe('созвон в пятницу');
    expect(updated.city).toBe('Warszawa');
    await expect(leads.create({ name: '', channel: 'email' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(leads.update({ id: lead.id, patch: { url: 'javascript:alert(1)' } })).rejects.toMatchObject({ code: 'VALIDATION' });
    await leads.remove({ id: lead.id });
    await expect(leads.get({ id: lead.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('runs the "Next lead" workflow within the daily limit and rotates variants', async () => {
    const { leads } = boot();
    for (const name of ['Kawiarnia A', 'Kawiarnia B', 'Kawiarnia C', 'Kawiarnia D']) {
      await leads.create({ name, channel: 'facebook', niche: 'kawiarnia', city: 'Kraków', status: 'queued' });
    }
    const variantsUsed: (number | null)[] = [];
    for (let i = 0; i < 3; i += 1) {
      const next = await leads.next();
      expect(next.status).toBe('ok');
      expect(next.compose?.text).toContain(next.lead!.name);
      variantsUsed.push(next.compose!.variantId);
      await leads.markSent({ leadId: next.lead!.id, kind: 'initial', templateId: next.compose!.templateId, variantId: next.compose!.variantId });
    }
    expect(variantsUsed[0]).not.toBe(variantsUsed[1]);
    expect(variantsUsed[1]).not.toBe(variantsUsed[2]);
    const blocked = await leads.next();
    expect(blocked.status).toBe('limit');
    expect(blocked.blockedChannels).toEqual(['facebook']);
    expect(blocked.meters.find((m) => m.channel === 'facebook')).toEqual({ channel: 'facebook', sent: 3, limit: 3 });
    const fourth = (await leads.list({ statuses: ['queued'] })).items[0]!;
    await expect(leads.markSent({ leadId: fourth.id, kind: 'initial' })).rejects.toMatchObject({ code: 'LIMIT' });
  });

  it('schedules follow-ups +4 / +9 and cools the lead down without a reply', async () => {
    const { leads } = boot('2026-10-01T10:00:00');
    const lead = await leads.create({ name: 'Joga Oddech', channel: 'email', status: 'queued' });
    let state = await leads.markSent({ leadId: lead.id, kind: 'initial' });
    expect(state.nextFollowUpOn).toBe('2026-10-05');

    app.clock.set('2026-10-05T10:00:00');
    const due = await leads.next();
    expect(due.lead?.id).toBe(lead.id);
    expect(due.compose?.kind).toBe('followup');
    expect(due.compose?.followUpNumber).toBe(1);
    state = await leads.markSent({ leadId: lead.id, kind: 'followup' });
    expect(state.nextFollowUpOn).toBe('2026-10-14');

    app.clock.set('2026-10-14T10:00:00');
    state = await leads.markSent({ leadId: lead.id, kind: 'followup' });
    expect(state.followUpsSent).toBe(2);
    expect(state.nextFollowUpOn).toBeNull();
    await expect(leads.markSent({ leadId: lead.id, kind: 'followup' })).rejects.toMatchObject({ code: 'CONFLICT' });

    app.clock.set('2026-10-21T10:00:00');
    expect((await leads.outreach()).followUpsDue).toBe(0);
    const cooled = (await leads.get({ id: lead.id })).lead;
    expect(cooled.status).toBe('paused');
    expect(cooled.cooldownUntil).toBe('2026-11-20');
    expect((await leads.get({ id: lead.id })).history).toHaveLength(3);
  });

  it('one letter per lead: without follow-ups a written lead stays «sent» and never gets a second first letter', async () => {
    const { leads } = boot('2026-10-01T10:00:00');
    app.ctx.settings.update('outreach', { followUpOffsets: [] });
    const lead = await leads.create({ name: 'Dental Smile', channel: 'email', status: 'queued' });
    await leads.markSent({ leadId: lead.id, kind: 'initial' });

    app.clock.set('2026-12-15T10:00:00'); // long past the old reply window and the 30-day cool-down
    await leads.outreach();
    const after = (await leads.get({ id: lead.id })).lead;
    expect(after.status).toBe('sent');
    expect(after.cooldownUntil).toBeNull();

    await leads.update({ id: lead.id, patch: { status: 'new' } }); // reopened by hand: still written to once
    expect(await leads.enqueue({ ids: [lead.id] })).toBe(0);
    await expect(leads.markSent({ leadId: lead.id, kind: 'initial' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await leads.get({ id: lead.id })).history).toHaveLength(1);
  });

  it('an address that already bounced a letter («blocked») is not offered as the next lead', async () => {
    const { leads } = boot('2026-10-01T10:00:00');
    const lead = await leads.create({ name: 'Harrier Tattoo', channel: 'email', contact: 'a@harrier.example', status: 'queued' });
    expect((await leads.next({ skip: [] })).lead?.id).toBe(lead.id);
    app.ctx.db.prepare("UPDATE leads SET email_state = 'blocked' WHERE id = ?").run(lead.id);
    expect((await leads.next({ skip: [] })).lead).toBeNull();
  });

  it('fires the follow-up digest toast once per day after the digest hour', async () => {
    const { leads } = boot('2026-10-01T10:00:00');
    const lead = await leads.create({ name: 'Fotograf Nowak', channel: 'facebook', status: 'queued' });
    await leads.markSent({ leadId: lead.id, kind: 'initial' });
    app.clock.set('2026-10-05T08:00:00');
    expect(runReminderTick(app.ctx)).toBe(0);
    app.clock.set('2026-10-05T09:30:00');
    expect(runReminderTick(app.ctx)).toBe(1);
    expect(app.notifier.shown[0]?.body).toContain('1 лид');
    expect(runReminderTick(app.ctx)).toBe(0);
    app.ctx.settings.update('notifications', { followUps: false });
    app.clock.set('2026-10-06T09:30:00');
    expect(runReminderTick(app.ctx)).toBe(0);
  });

  it('imports CSV (aliases, duplicates, bad rows) and exports it back', async () => {
    const { leads } = boot();
    const file = join(app.paths.dataDir, 'leads.csv');
    writeFileSync(
      file,
      [
        'Имя;Канал;Ссылка;Ниша;Город;Статус',
        'Kawiarnia Ziarno;fb;https://www.facebook.com/demo.ziarno;kawiarnia;Kraków;в очереди',
        'Kawiarnia Ziarno (дубль);fb;https://facebook.com/demo.ziarno/;kawiarnia;Kraków;',
        ';email;;;;',
        'Barber Kłos;;https://www.instagram.com/demo.klos;barber;Wrocław;',
        'Bad link;email;ftp://x;;;',
      ].join('\r\n'),
    );
    app.platform.nextOpenFiles = [file];
    const report = await leads.importCsv();
    expect(report).toMatchObject({ imported: 2, duplicates: 1 });
    expect(report?.errors.map((e) => e.line)).toEqual([4, 6]);
    const imported = (await leads.list({ sort: 'name' })).items;
    expect(imported.map((l) => [l.name, l.channel, l.status])).toEqual([
      ['Barber Kłos', 'instagram', 'new'],
      ['Kawiarnia Ziarno', 'facebook', 'queued'],
    ]);

    const out = join(app.paths.dataDir, 'export.csv');
    app.platform.nextSaveFile = out;
    expect(await leads.exportCsv({})).toEqual({ path: out, count: 2 });
    const again = leadsFromCsv(decodeTextFile(new Uint8Array(require('node:fs').readFileSync(out))));
    expect(again.rows.map((r) => r.lead.name).sort()).toEqual(['Barber Kłos', 'Kawiarnia Ziarno']);
  });

  it('decodes Excel ANSI exports (cp1251)', () => {
    const cp1251 = new Uint8Array([0xc8, 0xec, 0xff, 0x3b, 0xc3, 0xee, 0xf0, 0xee, 0xe4]); // "Имя;Город"
    expect(decodeTextFile(cp1251)).toBe('Имя;Город');
  });

  it('applies assistant proposals only after confirmation', async () => {
    const { leads } = boot();
    const actions = app.client(actionsContract);
    const lead = await leads.create({ name: 'Piekarnia Zakwas', channel: 'useme', status: 'queued' });
    const proposal = app.ctx.actions.propose({ kind: 'lead.update', payload: { leadId: lead.id, status: 'replied', appendNote: 'просят смету' }, source: 'assistant' });
    expect(proposal.title).toContain('ответил');
    expect((await leads.get({ id: lead.id })).lead.status).toBe('queued');
    await actions.confirm({ id: proposal.id });
    const after = (await leads.get({ id: lead.id })).lead;
    expect(after.status).toBe('replied');
    expect(after.notes).toContain('просят смету');
  });
});

describe('import with column mapping (CSV and JSON)', () => {
  it('guesses a mapping, reads nested JSON, dedupes by url or name + city, and a dry run writes nothing', async () => {
    const { guessMapping, leadsFromRecords, sourceFromText, leadIdentity } = await import('./csv');
    const json = JSON.stringify({
      contacts: [
        { title: 'Barber One', city: 'Wrocław', links: { instagram: 'https://instagram.com/barberone' }, phone: '+48 600 100 200' },
        { title: 'Barber One', city: 'Wrocław', links: { instagram: 'https://instagram.com/barberone/' } },
        { title: 'Fade Lab', city: 'Wrocław', links: { instagram: '' } },
        { title: '', city: 'Opole' },
      ],
    });
    const source = sourceFromText(json, 'barber_contacts.json');
    expect(source.columns).toEqual(['title', 'city', 'links.instagram', 'phone']);
    const mapping = { ...guessMapping(source.columns), name: 'title', url: 'links.instagram' };
    expect(mapping).toMatchObject({ city: 'city', contact: 'phone', name: 'title', url: 'links.instagram' });
    const parsed = leadsFromRecords(source.records, source.columns, mapping);
    expect(parsed.rows.map((r) => r.lead.name)).toEqual(['Barber One', 'Barber One', 'Fade Lab']);
    expect(parsed.errors).toHaveLength(1);
    expect(leadIdentity({ name: 'A', city: 'X', url: '' })).toBe(leadIdentity({ name: ' a ', city: 'x', url: '' }));
    expect(leadIdentity({ name: 'A', city: 'X', url: '' })).not.toBe(leadIdentity({ name: 'A', city: 'Y', url: '' }));
  });

  it('semicolon CSV with Polish headers maps by itself', async () => {
    const { sourceFromText, guessMapping } = await import('./csv');
    const source = sourceFromText('nazwa;miasto;kontakt\nStudio;Kraków;a@b.pl\n', 'x.csv');
    expect(guessMapping(source.columns)).toEqual({ name: 'nazwa', city: 'miasto', contact: 'kontakt' });
  });
});

describe('import wizard flow', () => {
  it('open → dry run (writes nothing) → commit; a remapped column is respected; commit twice is refused', async () => {
    const { leads } = boot();
    const file = join(app.paths.dataDir, 'barber_contacts.json');
    writeFileSync(file, JSON.stringify([{ title: 'Barber One', town: 'Wrocław', ig: 'https://instagram.com/barberone' }, { title: 'Fade Lab', town: 'Opole', ig: '' }]));
    app.platform.nextOpenFiles = [file];
    const session = await leads.importOpen();
    expect(session).toMatchObject({ file: 'barber_contacts.json', total: 2, columns: ['title', 'town', 'ig'] });
    const mapping = { name: 'title', city: 'town', url: 'ig' };
    const preview = await leads.importPreview({ token: session!.token, mapping });
    expect(preview).toMatchObject({ total: 2, fresh: 2, duplicates: 0, errorCount: 0 });
    expect((await leads.list({})).total).toBe(0);
    const report = await leads.importCommit({ token: session!.token, mapping });
    expect(report).toMatchObject({ imported: 2, duplicates: 0 });
    expect((await leads.list({ sort: 'name' })).items.map((l) => [l.name, l.city, l.channel])).toEqual([
      ['Barber One', 'Wrocław', 'instagram'],
      ['Fade Lab', 'Opole', 'other'],
    ]);
    await expect(leads.importCommit({ token: session!.token, mapping })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    app.platform.nextOpenFiles = [file];
    const again = await leads.importOpen();
    expect(await leads.importPreview({ token: again!.token, mapping })).toMatchObject({ fresh: 0, duplicates: 2 });
  });
});

describe('re-import merges into existing leads', () => {
  it('moves status forward and appends notes without regressing or duplicating', async () => {
    const { leads } = boot();
    const file = join(app.paths.dataDir, 'sheet.csv');
    const write = (rows: string[]): void => writeFileSync(file, ['nazwa;link;status;notatki;ostatni kontakt', ...rows].join('\r\n'));
    app.clock.set('2026-10-17T09:00:00');
    write(['Barber A;https://instagram.com/a;nowy;tylko IG;', 'Barber B;https://instagram.com/b;nowy;;']);
    app.platform.nextOpenFiles = [file];
    expect(await leads.importCsv()).toMatchObject({ imported: 2, updated: 0 });

    // the sheet moved on: A was written to, B answered earlier in the app and must not go back to "sent"
    const b = (await leads.list({ sort: 'name' })).items.find((l) => l.name === 'Barber B')!;
    await leads.update({ id: b.id, patch: { status: 'replied' } });
    write(['Barber A;https://instagram.com/a;wysłano;\"tylko IG\nautoodpowiedź\";12.10.2026', 'Barber B;https://instagram.com/b;wysłano;;12.10.2026', 'Barber C;https://instagram.com/c;nowy;;']);
    app.platform.nextOpenFiles = [file];
    const report = await leads.importCsv();
    expect(report).toMatchObject({ imported: 1, duplicates: 2, updated: 2 });
    const byName = new Map((await leads.list({ sort: 'name' })).items.map((l) => [l.name, l]));
    expect(byName.get('Barber A')).toMatchObject({ status: 'sent', lastContactOn: '2026-10-12', nextFollowUpOn: '2026-10-16' });
    expect(byName.get('Barber A')!.notes).toBe('tylko IG\nautoodpowiedź');
    // B keeps its status (never back to "sent") but learns the contact date and gets no follow-up scheduled
    expect(byName.get('Barber B')).toMatchObject({ status: 'replied', lastContactOn: '2026-10-12', nextFollowUpOn: null });

    app.platform.nextOpenFiles = [file];
    expect(await leads.importCsv()).toMatchObject({ imported: 0, updated: 0 });
  });
});

describe('refresh from the linked file', () => {
  it('has no link before the first wizard import; afterwards re-reads the file with the saved mapping', async () => {
    const { leads } = boot();
    const file = join(app.paths.dataDir, 'sheet.json');
    writeFileSync(file, JSON.stringify([{ title: 'Barber One', town: 'Wrocław', state: 'nowy' }]));
    expect(await leads.importLinked()).toBeNull();
    await expect(leads.importRefresh()).rejects.toMatchObject({ code: 'NOT_FOUND' });

    app.platform.nextOpenFiles = [file];
    const session = await leads.importOpen();
    const mapping = { name: 'title', city: 'town', status: 'state' };
    await leads.importCommit({ token: session!.token, mapping });
    expect(await leads.importLinked()).toEqual({ file: 'sheet.json' });

    writeFileSync(file, JSON.stringify([{ title: 'Barber One', town: 'Wrocław', state: 'wysłano' }, { title: 'Fade Lab', town: 'Opole', state: 'nowy' }]));
    expect(await leads.importRefresh()).toMatchObject({ imported: 1, duplicates: 1, updated: 1 });
    const byName = new Map((await leads.list({})).items.map((l) => [l.name, l]));
    expect(byName.get('Barber One')!.status).toBe('sent');
    expect(byName.size).toBe(2);
  });
});
