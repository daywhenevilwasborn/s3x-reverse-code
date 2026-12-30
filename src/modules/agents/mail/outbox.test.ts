import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { inWindow } from './send-window';
import { OutboxService, PRACTICE_MARK, TAINTED_ISSUE } from './outbox';
import { parseDraft, tidyBody, usDashes } from './letter-text';
import { setMailerFactory } from './mailer';
import { splitDrafts } from './letter-style';
import { NO_PASSWORD_HERE } from './mail-reach';
import { lettersCount } from '../run/letters-count';

let app: TestApp;
afterEach(() => {
  setMailerFactory(null);
  app?.close();
});

const FOOTER = `Lulu, madetobetouched / https://madetobetouched.pages.dev / ul. Przykładowa 1, 00-001 Wrocław, Poland / If you'd rather not hear from me, reply "no" and I won't write again.`;
const draft = (id: number, subject: string, text: string) => `## Лид #${id}: Test
**Канал:** email
**Причина (из проверки):** x
**Тема:** ${subject}
**Текст:** ${text}

${FOOTER}`;

const GOOD = "Hi, I'm Lulu, an independent web designer working remotely from Europe. On a phone, example.com doesn't adapt to the screen. I can build a free preview with your real menu and an order button. Want me to send it?";

const IN_WINDOW = '2026-10-15T14:00:00Z'; // Thursday 16:00 in Warsaw

async function setup(now = IN_WINDOW) {
  app = createTestApp({ now, modules: ['agents', 'leads', 'templates'] });
  const api = app.client(agentsContract);
  const leads = app.client(leadsContract);
  const sent: { to: string; subject: string; text: string; headers?: Record<string, string> }[] = [];
  let fail = false;
  setMailerFactory(() => ({
    verify: async () => {
      if (fail) throw new Error('auth failed');
    },
    sendMail: async (m) => {
      if (fail) throw new Error('smtp down');
      sent.push(m);
    },
  }));
  await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 5, enabled: true, password: 'app pass word' });
  const lead = await leads.create({ name: 'Cafe One', channel: 'email', contact: 'owner@example.com', city: 'Austin, TX', niche: 'cafe', language: 'en', url: '' });
  await leads.enqueue({ ids: [lead.id] });
  const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
  const task = await api.taskCreate({ agentId: letters.id, title: 'Письма США', brief: '' });
  const svc = new OutboxService(app.ctx, agentsService(app.ctx));
  return { api, leads, sent, svc, lead, task, setFail: (v: boolean) => (fail = v) };
}

describe('outbox', () => {
  it('parses a draft block and puts the footer on separate lines', () => {
    const [b] = splitDrafts(draft(7, 'A website for Cafe One', GOOD));
    const d = parseDraft(b!)!;
    expect(d.leadId).toBe(7);
    expect(d.subject).toBe('A website for Cafe One');
    expect(d.body).toContain('ul. Przykładowa 1, 00-001 Wrocław, Poland\n\nIf you\'d rather');
    expect(tidyBody('x\n---')).toBe('x');
    expect(parseDraft({ heading: 'Лид #1: A', body: '**Канал:** instagram\n**Тема:** не нужна\n**Текст:** hi' })).toBeNull();
  });

  it('knows the working hours of each region in Warsaw time', () => {
    expect(inWindow('us', new Date('2026-10-15T14:00:00Z'))).toBe(true); // 16:00 Thu
    expect(inWindow('us', new Date('2026-10-15T08:00:00Z'))).toBe(false); // 10:00 Warsaw: USA is asleep
    expect(inWindow('pl', new Date('2026-10-15T08:00:00Z'))).toBe(true);
    expect(inWindow('pl', new Date('2026-10-17T08:00:00Z'))).toBe(false); // Saturday
  });

  it('keeps the autosender off until the connection is verified, then sends one clean letter and marks the lead', async () => {
    const { api, leads, sent, svc, lead, task } = await setup();
    await expect(api.mailboxAuto({ region: 'us', on: true })).rejects.toThrow();
    const verified = await api.mailboxVerify({ region: 'us' });
    expect(verified.find((m) => m.region === 'us')!.verifiedAt).not.toBeNull();
    expect(JSON.stringify(verified)).not.toContain('app pass word');
    await api.mailboxAuto({ region: 'us', on: true });

    agentsService(app.ctx).setTaskState(task.id, 'waiting', 'drafts');
    expect(svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false)).toBe(1);
    // every draft waits for the owner first; nothing goes out by itself
    expect((await api.outbox())[0]!.status).toBe('held');
    expect(await svc.tick()).toBe(0);
    await api.outboxRelease({ id: (await api.outbox())[0]!.id });
    expect((await api.outbox())[0]!.status).toBe('ready');
    expect(await svc.tick()).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('owner@example.com');
    expect(sent[0]!.text).toContain('reply "no"');
    expect(sent[0]!.headers?.['List-Unsubscribe']).toContain('unsubscribe');
    expect((await leads.get({ id: lead.id })).lead.status).toBe('sent');
    expect((await api.outbox())[0]!.status).toBe('sent');
    expect((await api.tasks({})).find((t) => t.id === task.id)!.status).toBe('done');
    // one letter per lead, and a pause between letters
    expect(await svc.tick()).toBe(0);
  });

  it('holds a draft that breaks the style: only by hand, never by itself', async () => {
    const { api, sent, svc, lead, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    await api.mailboxAuto({ region: 'us', on: true });
    svc.ingest(task.id, 'us', draft(lead.id, 'A website', `${GOOD} Starter $390 for one page.`), () => false);
    const [item] = await api.outbox();
    expect(item!.status).toBe('held');
    expect(item!.issues.join(' ')).toContain('цена');
    expect(await svc.tick()).toBe(0);
    expect(sent).toHaveLength(0);
    await api.outboxSend({ id: item!.id });
    expect(sent).toHaveLength(1);
  });

  it('does not send outside the working hours', async () => {
    const { api, sent, svc, lead, task } = await setup('2026-10-15T08:00:00Z');
    await api.mailboxVerify({ region: 'us' });
    await api.mailboxAuto({ region: 'us', on: true });
    svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false);
    expect(await svc.tick()).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it('switches the autosender off after three failures in a row', async () => {
    const { api, svc, lead, task, setFail } = await setup();
    await api.mailboxVerify({ region: 'us' });
    await api.mailboxAuto({ region: 'us', on: true });
    svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false);
    setFail(true);
    const [item] = await api.outbox();
    for (let i = 0; i < 3; i += 1) await expect(svc.send(item!.id)).rejects.toThrow();
    const box = (await api.mailboxes()).find((m) => m.region === 'us')!;
    expect(box.auto).toBe(false);
    expect(box.lastError).toContain('smtp down');
  });

  it('forgets the verification when the password changes', async () => {
    const { api } = await setup();
    await api.mailboxVerify({ region: 'us' });
    const before = (await api.mailboxes()).find((m) => m.region === 'us')!;
    expect(before.verifiedAt).not.toBeNull();
    const after = await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 5, enabled: true, password: 'new-one' });
    expect(after.find((m) => m.region === 'us')!.verifiedAt).toBeNull();
  });
});

describe('drafts from a careless writer (2026-11-03)', () => {
  it('reads «#### **1. Name (email)**» with «Черновик:» and finds the lead by name', async () => {
    const { splitDrafts, withUsFooter, US_FOOTER } = await import('./letter-style');
    const { parseDraft } = await import('./letter-text');
    const text = '### Черновики\n\n#### **1. Peony Lake (email)**\n**Тема:** Broken code on peonylake.com\n**Черновик:**\nHi, I\'m Lulu. Your homepage shows code. Want me to do it?\n\n---\n';
    const blocks = splitDrafts(text);
    expect(blocks).toHaveLength(1);
    const d = parseDraft(blocks[0]!);
    expect(d).toMatchObject({ leadId: 0, name: 'Peony Lake', subject: 'Broken code on peonylake.com' });
    expect(withUsFooter(d!.body).endsWith(US_FOOTER)).toBe(true);
    // a footer the writer typed itself is replaced, not doubled
    const twice = withUsFooter(withUsFooter('Hi.\n\nLulu, madetobetouched / x / ul. Przykładowa 1'));
    expect(twice.match(/Przykładowa 1/g)).toHaveLength(1);
  });
});

describe('warm-up of the mailbox (2026-11-03)', () => {
  it('ramps 6 → 25 a day', async () => {
    const { warmupCap } = await import('./send-window');
    expect([0, 2, 3, 7, 14, 21, 60].map(warmupCap)).toEqual([6, 6, 10, 15, 20, 25, 25]);
  });
});

describe('skipped-leads list in a draft (2026-11-04)', () => {
  it('cuts «Пропущено без письма» out of the letter and keeps the footer', () => {
    const body = tidyBody(`Hi, I'm Lulu. Would that help?

Пропущено без письма:
- лидов для личных сообщений (Instagram/Facebook) пропущено: 1, почтой их не отправить

${FOOTER}`);
    expect(body).not.toContain('Пропущено');
    expect(body).toContain('Would that help?');
    expect(body).toContain('Przykładowa 1');
  });

  it('cuts the runner line «Пропущены: #id — движок вернул пустой ответ» (2026-11-09)', () => {
    const body = tidyBody(`Hi! I'm Lulu.
Would you like that?

Пропущены: #538 — движок вернул пустой ответ

${FOOTER}`);
    expect(body).not.toContain('Пропущены');
    expect(body).toContain('Would you like that?');
    expect(body).toContain('Przykładowa 1');
  });
});

describe('a draft from a task that read text nobody vouched for (22.11)', () => {
  it('waits for the owner even when the writer is trusted', async () => {
    const { api, svc, lead, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    vi.spyOn(svc.boxes, 'trusted').mockReturnValue(true);
    expect(svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false, { tainted: true })).toBe(1);
    const [row] = svc.items();
    expect(row!.status).toBe('held');
    expect(row!.issues).toContain(TAINTED_ISSUE);
  });
});

describe('practice run of the letter writer (2026-11-04)', () => {
  it('holds a practice draft even when clean and does not count it against the mailbox day', async () => {
    const { api, svc, lead } = await setup();
    await api.mailboxVerify({ region: 'us' });
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Учебные письма США', brief: '' });
    expect(svc.draftRoom('us').room).toBe(5);
    expect(svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false)).toBe(1);
    const [row] = svc.items();
    expect(row!.status).toBe('held');
    expect(row!.issues[0]).toContain('[учебный]');
    expect(svc.draftRoom('us').room).toBe(5);
    svc.release(row!.id);
    expect(svc.draftRoom('us').room).toBe(4);
  });
});

describe('a held draft nobody decided on stops taking the day (2026-11-26)', () => {
  it('counts a held draft for a day, then frees its place while it keeps waiting', async () => {
    const { api, svc, lead, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    expect(svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false)).toBe(1);
    const [row] = svc.items();
    expect(row!.status).toBe('held');
    expect(svc.draftRoom('us').room).toBe(4);
    app.ctx.db.prepare('UPDATE agent_outbox SET created_at = ? WHERE id = ?').run(new Date(app.ctx.clock.now().getTime() - 25 * 3_600_000).toISOString(), row!.id);
    expect(svc.draftRoom('us').room).toBe(5);
    expect(svc.items()[0]!.status).toBe('held');
  });
});

describe('a letter that can never go gives its place back (2026-11-05)', () => {
  it('drops a waiting letter to an address that bounced before, and the region writer is refilled during the day', async () => {
    const { api, svc, lead, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    const s = agentsService(app.ctx);
    s.setTaskState(task.id, 'waiting', 'drafts');
    expect(svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false)).toBe(1);
    svc.release(svc.items()[0]!.id);
    expect(svc.draftRoom('us').room).toBe(4);
    // the address bounced on another letter: this one is taken off at once, not at the moment of sending
    app.ctx.db.prepare("UPDATE leads SET email_state = 'blocked' WHERE id = ?").run(lead.id);
    expect(svc.draftRoom('us').room).toBe(5);
    const [row] = svc.items();
    expect(row!.status).toBe('skipped');
    expect(row!.error).toBe('адрес уже отбивал письмо');
    // the day's circle has run (a letters task exists today) and the writer is free: the freed place is refilled
    s.setMeta('autorun', '1');
    app.ctx.db.prepare("UPDATE agent_tasks SET status = 'done' WHERE agent_id = (SELECT agent_id FROM agent_tasks WHERE id = ?)").run(task.id);
    expect(svc.shifts.nudge()).toBe(1);
    expect(svc.shifts.nudge()).toBe(0);
  });
});

describe('a letter the site no longer bears out (2026-12-29)', () => {
  it('leaves the queue by itself, unless the owner let it go himself', async () => {
    const { api, svc, lead, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    agentsService(app.ctx).setTaskState(task.id, 'waiting', 'drafts');
    expect(svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false)).toBe(1);
    const { id } = svc.items()[0]!;
    svc.release(id);
    const set = (by: string): void => void app.ctx.db.prepare("UPDATE agent_outbox SET body = 'Hi,' || char(10, 10) || 'On a phone, cafe.example shows a shrunken desktop version of the page.', created_at = '2026-01-01T00:00:00Z', approved_by = ? WHERE id = ?").run(by, id);
    app.ctx.db.prepare('UPDATE leads SET screen_detail = ?, screen_checked_at = ? WHERE id = ?').run(JSON.stringify({ problems: ['no_https'], proof: 6 }), '2026-01-02T00:00:00Z', lead.id);
    set('owner');
    expect(svc.draftRoom('us').room).toBe(4);
    set('');
    expect(svc.draftRoom('us').room).toBe(5);
    expect(svc.items()[0]).toMatchObject({ status: 'skipped', error: expect.stringContaining('не подтвердила') });
  });
});

describe('country and copies (2026-11-05 evening)', () => {
  it('takes off a waiting letter when the lead site shows another country, and flags a near copy of a recent letter', async () => {
    const { api, leads, svc, lead, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    agentsService(app.ctx).setTaskState(task.id, 'waiting', 'drafts');
    expect(svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false)).toBe(1);
    svc.release(svc.items()[0]!.id);
    app.ctx.db.prepare("UPDATE leads SET notes = 'страна сайта: CA (BC V5L 1A1)' WHERE id = ?").run(lead.id);
    expect(svc.draftRoom('us').room).toBe(5);
    expect(svc.items()[0]!.status).toBe('skipped');
    expect(svc.items()[0]!.error).toContain('страна сайта CA');
    // a second lead gets the same words: flagged as a near copy
    const other = await leads.create({ name: 'Cafe Two', channel: 'email', contact: 'two@example.com', city: 'Austin, TX', niche: 'cafe', language: 'en', url: '' });
    app.ctx.db.prepare("UPDATE leads SET notes = '' WHERE id = ?").run(lead.id);
    app.ctx.db.prepare("UPDATE agent_outbox SET status = 'sent' WHERE lead_id = ?").run(lead.id);
    expect(svc.ingest(task.id, 'us', draft(other.id, 'A website for Cafe Two', GOOD), () => false)).toBe(1);
    const twin = svc.items().find((i) => i.to === 'two@example.com')!;
    expect(twin.issues.join(' ')).toMatch(/почти копия письма #\d+/);
  });
});

describe('brake on bounces (2026-11-04)', () => {
  it('halves the day for a spam-filter bounce, but not for one from an address that was never the business', async () => {
    const { api, svc, lead } = await setup();
    await api.mailboxVerify({ region: 'us' });
    const db = app.ctx.db;
    db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, error, created_at, sent_at) VALUES ('us', 'us', ?, 'x@example.com', 's', 'b', 'sent', '', '', ?, ?)").run(lead.id, IN_WINDOW, IN_WINDOW);
    const cap = () => svc.draftRoom('us').cap;
    expect(cap()).toBe(5);
    db.prepare("INSERT INTO activity (at, module, kind, params, ref_id) VALUES (?, 'leads', 'lead.bounced', ?, ?)").run(IN_WINDOW, JSON.stringify({ name: 'Cafe One', reason: 'spam_filter' }), lead.id);
    expect(cap()).toBe(3);
    db.prepare("UPDATE activity SET params = ? WHERE kind = 'lead.bounced'").run(JSON.stringify({ name: 'Cafe One', reason: 'spam_filter', misaddressed: true }));
    expect(cap()).toBe(5);
  });
});

describe('several mailboxes per region (2026-11-05)', () => {
  it('gives every mailbox its own writer; the mailboxes of a country send at the same time, each with its own pause', async () => {
    const { api, svc, lead, leads, sent } = await setup();
    await api.mailboxVerify({ region: 'us' });
    const added = await api.mailboxAdd({ region: 'us' });
    expect(added.filter((b) => b.region === 'us').map((b) => b.id)).toEqual(['us', 'us.2']);
    expect((await api.overview()).find((a) => a.slug === 'letters-us2')?.department).toBe('mail-us');
    await api.mailboxSave({ id: 'us.2', preset: 'gmx', host: 'mail.gmx.com', port: 587, secure: false, user: 'sender@gmx.com', fromName: 'Lulu', fromEmail: 'sender@gmx.com', perDay: 5, enabled: true, password: 'p2' });
    await api.mailboxVerify({ id: 'us.2' });
    // both writers may write at once, each for its own mailbox
    expect(svc.draftRoom('us').room).toBe(5);
    expect(svc.draftRoom('us.2').room).toBe(5);
    // a lead taken by one writer is not given to the other
    expect(svc.holdLead(lead.id, 'us')).toBe(true);
    expect(svc.holdLead(lead.id, 'us.2')).toBe(false);
    expect(svc.holdLead(lead.id, 'us')).toBe(true);

    const mk = async (name: string, mail: string) => {
      const l = await leads.create({ name, channel: 'email', contact: mail, city: 'Austin, TX', niche: 'cafe', language: 'en', url: '' });
      await leads.enqueue({ ids: [l.id] });
      return l;
    };
    const two = await mk('Cafe Two', 'two@example.com');
    const three = await mk('Cafe Three', 'three@example.com');
    const db = app.ctx.db;
    const put = db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', ?, ?, ?, 's', 'b', 'ready', '', ?)");
    put.run('us', lead.id, 'owner@example.com', IN_WINDOW);
    put.run('us', three.id, 'three@example.com', IN_WINDOW);
    put.run('us.2', two.id, 'two@example.com', IN_WINDOW);
    await api.mailboxAuto({ id: 'us', on: true });
    await api.mailboxAuto({ id: 'us.2', on: true });
    expect(await svc.tick()).toBe(2); // both mailboxes send in the same minute
    expect(await svc.tick()).toBe(0); // each one rests after its letter
    app.clock.set('2026-10-15T14:03:00Z');
    expect(await svc.tick()).toBe(0); // 3 minutes + 1 after the first letter of the day
    app.clock.set('2026-10-15T14:04:00Z');
    expect(await svc.tick()).toBe(1);
    expect(sent.map((m) => m.to)).toEqual(['owner@example.com', 'two@example.com', 'three@example.com']);
    // a letter goes only from the mailbox its writer wrote it for
    expect((db.prepare("SELECT mailbox FROM agent_outbox WHERE status = 'sent' ORDER BY sent_at, id").all() as { mailbox: string }[]).map((r) => r.mailbox)).toEqual(['us', 'us.2', 'us']);
    const boxes = await api.mailboxes();
    expect(boxes.find((b) => b.id === 'us.2')!.sentToday).toBe(1);
    const other = two;

    await expect(api.mailboxRemove({ id: 'us' })).rejects.toThrow();
    const left = await api.mailboxRemove({ id: 'us.2' });
    expect(left.some((b) => b.id === 'us.2')).toBe(false);
    // its letters stay in the history, but a new mailbox in that slot starts its warm-up from zero
    expect((db.prepare('SELECT mailbox FROM agent_outbox WHERE lead_id = ?').get(other.id) as { mailbox: string }).mailbox).toMatch(/^us\.2~/);
    expect(app.ctx.secrets.get('mail.pass.us.2')).toBeNull();
  });
});

describe('pre-review flags', () => {
  it('asks to look at Maps for a parked site and at the site for «no booking»', async () => {
    const { reviewFlags } = await import('./letter-text');
    expect(reviewFlags('{"problems":["parked"]}', '').join()).toMatch(/КАРТАХ/);
    expect(reviewFlags('{"problems":["no_booking"]}', '').join()).toMatch(/НА САЙТЕ/);
    expect(reviewFlags('{"problems":["cert"]}', '')).toEqual([]);
  });

  it('catches facts the site check contradicts and a leaked writer report', async () => {
    const { factFlags } = await import('./letter-text');
    const open = '{"problems":["no_booking"],"reachable":true}';
    expect(factFlags(open, 'Bakery website not loading\nI noticed that your website does not load right now').join()).toMatch(/не открывается/);
    expect(factFlags('{"problems":["unreachable"],"reachable":false}', 'your website does not load right now')).toEqual([]);
    // the speed offer itself says «what slows your site down»: that is not «the site is down»
    expect(factFlags('{"problems":["slow"],"reachable":true}', 'I can find what slows your site down on phones')).toEqual([]);
    expect(factFlags(open, 'it looks like your website is down').join()).toMatch(/не открывается/);
    // a broken image is not a site that is down (six such letters were taken off as «ЛОЖЬ», the check had found broken_media)
    const media = '{"problems":["broken_media"],"reachable":true}';
    expect(factFlags(media, 'Hi,\n\nAn image on the hardwoodhue.com homepage doesn\'t load: "image-2023-12-09T094745.015-1.png".')).toEqual([]);
    expect(factFlags(media, 'When I open nettlestudio.com, some images on the homepage do not load, so visitors see empty boxes.')).toEqual([]);
    expect(factFlags(media, 'On the homepage of lumenry.com, an image file called "logo.svg" does not load.')).toEqual([]);
    expect(factFlags(media, 'On the encoreshirts.com homepage, the image "blue-model.png" does not load.')).toEqual([]);
    // the site itself, in the same letter as a photo, is still caught
    expect(factFlags(media, 'Your website does not load, so nobody sees the photos of your work.').join()).toMatch(/не открывается/);
    expect(factFlags('{"problems":[],"reachable":true}', "I couldn't find a way to book or order online").join()).toMatch(/записи\/заказа/);
    expect(factFlags(open, "I couldn't find a way to book or order online")).toEqual([]);
    expect(factFlags(open, 'Your site shows a security warning').join()).toMatch(/сертификат/);
    // every remark quotes the sentence it stands on, so a misreading is seen at once
    expect(factFlags(open, 'Hi,\n\nYour site shows a security warning when it opens.').join()).toContain('— «Your site shows a security warning when it opens.»');
    // one reader for every fact: a fact the check did not find is caught whatever it is, not only three of them
    expect(factFlags(open, 'Hi,\n\nThe x.example homepage still shows "Lorem ipsum dolor".').join()).toMatch(/текст-заглушка шаблона/);
    // an offer is not a fact: «your online booking button» says nothing about their booking (letter #172)
    expect(factFlags('{"problems":["slow"],"reachable":true}', 'Hi,\n\nI can put together a fast site with your online booking button.')).toEqual([]);
    // a template variable in quotes is code, not template text (letter #203)
    expect(factFlags('{"problems":["raw_code"],"reachable":true}', 'Hi,\n\nThe homepage shows "{{placeholder_dpni}}" as plain text, which is leftover website code.')).toEqual([]);
    expect(factFlags('{"problems":["cert"],"reachable":true}', 'Your site shows a security warning')).toEqual([]);
    expect(factFlags('{"problems":["cert"],"reachable":true}', 'text\n\n**Итог:**\n- Сделано: 3 черновика').join()).toMatch(/отчёт агента/);
  });

  it('cuts a writer report that starts with *** off the letter', () => {
    expect(tidyBody('Hi, I can fix it. Want me to?\n\n***\n\n**Итог:**\n- **Сделано:** 3 черновика')).toBe('Hi, I can fix it. Want me to?');
  });
});

describe('settled letter tasks', () => {
  it('closes a waiting task with no open letters after two quiet hours, keeps one with a held draft', async () => {
    const { svc, lead, task, api } = await setup();
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const empty = await api.taskCreate({ agentId: letters.id, title: 'Письма США · пусто', brief: '' });
    const s = agentsService(app.ctx);
    s.setTaskState(task.id, 'waiting', 'drafts');
    s.setTaskState(empty.id, 'waiting', 'Сегодня писем не готовлю');
    svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false);
    expect(svc.closeSettled(new Date('2026-10-15T15:00:00Z'))).toBe(0); // too fresh
    expect(svc.closeSettled(new Date('2026-10-15T17:00:00Z'))).toBe(1);
    const all = await api.tasks({});
    expect(all.find((t) => t.id === empty.id)!.status).toBe('done');
    expect(all.find((t) => t.id === task.id)!.status).toBe('waiting');
  });
});

describe('a reply gets a draft answer (2026-11-05)', () => {
  it('the inbox asks the region writer for an answer; the recipe gives it our letter, their words and the prices', async () => {
    const { lead } = await setup();
    const db = app.ctx.db;
    db.prepare("INSERT INTO agent_outbox (region, lead_id, to_addr, subject, body, status, issues, error, created_at, sent_at) VALUES ('us', ?, 'owner@example.com', 'Booking on cafe.example', 'Hi, I''m Lulu. No booking online. $129. Want me to do it?', 'sent', '', '', ?, ?)").run(lead.id, IN_WINDOW, IN_WINDOW);
    const svc = agentsService(app.ctx);
    const { InboxService } = await import('./inbox');
    const inbox = new InboxService(app.ctx, svc, () => []);
    await inbox.handle('us', { from: 'Owner <owner@example.com>', subject: 'Re: Booking on cafe.example', raw: 'From: Owner <owner@example.com>\r\nSubject: Re: Booking on cafe.example\r\n\r\nHow long would it take?' });
    const task = svc.tasks().find((t) => t.title.startsWith(`Ответ лиду #${lead.id}`));
    expect(task).toBeDefined();
    const { pickRecipe } = await import('../run/recipes/index');
    const recipe = await pickRecipe('letters', { ctx: app.ctx, svc, hasKey: () => false, taskTitle: task!.title, taskBrief: task!.brief, box: {} as never, emit: () => {} });
    expect(recipe?.ask).toContain('ответил на наше письмо');
    expect(recipe?.evidence).toContain('How long would it take?');
    expect(recipe?.evidence).toContain('Booking on cafe.example');
    expect(recipe?.evidence).toContain('no_booking 129');
  });
});

describe('clean drafts go faster (2026-11-05)', () => {
  it('no «check the site» remark when the deeper check read the inner pages; only clean held drafts are released at once', async () => {
    const { reviewFlags } = await import('./letter-text');
    const detail = JSON.stringify({ problems: ['no_booking'] });
    expect(reviewFlags(detail, 'site-check [2026-11-05]: no_booking (записи/заказа нет: смотрел главную и /services, /contact)')).toEqual([]);
    expect(reviewFlags(detail, 'site-check [2026-11-03]: no_booking')[0]).toContain('ПРОВЕРИТЬ НА САЙТЕ');
    const { svc, lead } = await setup();
    const db = app.ctx.db;
    const other = (await app.client(leadsContract).create({ name: 'Cafe Two', channel: 'email', contact: 'two@example.com', city: 'Austin, TX', niche: 'cafe', language: 'en', url: '' })).id;
    db.prepare("INSERT INTO agent_outbox (region, lead_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', ?, 'a@example.com', 's', 'b', 'held', '', ?)").run(lead.id, IN_WINDOW);
    db.prepare("INSERT INTO agent_outbox (region, lead_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', ?, 'b@example.com', 's', 'b', 'held', 'ЛОЖЬ: x', ?)").run(other, IN_WINDOW);
    const after = svc.releaseClean();
    expect(after.filter((i) => i.status === 'ready')).toHaveLength(1);
    expect(after.filter((i) => i.status === 'held')).toHaveLength(1);
  });
});

describe('test letters', () => {
  it('sends an exact copy of a queued letter to the owner, and leaves the queue alone', async () => {
    const { api, sent, svc, lead, task } = await setup();
    svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false);
    const item = (await api.outbox()).find((i) => i.leadId === lead.id)!;
    await api.mailboxTest({ id: 'us', to: 'owner-test@example.com', copyOf: item.id });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'owner-test@example.com', subject: item.subject, text: item.body });
    expect(sent[0]!.headers?.['List-Unsubscribe']).toContain('mailto:me@proton.me');
    const after = (await api.outbox()).find((i) => i.id === item.id)!;
    expect(after.status).toBe(item.status);
    await expect(api.mailboxTest({ id: 'us', to: 'owner-test@example.com', copyOf: 999999 })).rejects.toThrow('нет');
  });
  it('keeps where a copy of a real letter landed, and the report on unanswered letters stops asking for a check already made', async () => {
    const { api, sent, svc, lead, task } = await setup();
    await expect(api.placementTest({ id: 'us', to: 'owner@mail.example' })).rejects.toThrow('копировать нечего');
    svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false);
    const item = (await api.outbox()).find((i) => i.leadId === lead.id)!;
    app.ctx.db.prepare("UPDATE agent_outbox SET status = 'sent', sent_at = ?, mailbox = 'us' WHERE id = ?").run(IN_WINDOW, item.id);
    const box = async () => (await api.mailboxes()).find((b) => b.id === 'us')!;
    expect((await box()).placement).toBeNull();
    expect(lettersCount(app.ctx.db)).toContain('Чего данные не покажут');

    await api.placementTest({ id: 'us', to: 'owner@Mail.example' });
    expect(sent.at(-1)).toMatchObject({ to: 'owner@Mail.example', subject: item.subject });
    const check = (await box()).placement!;
    expect(check).toMatchObject({ service: 'mail.example', letter: item.id, where: null });
    expect(JSON.stringify(check)).not.toContain('owner@');
    // sent, not looked at yet: still an open question
    expect(lettersCount(app.ctx.db)).toContain('Чего данные не покажут');

    await api.placementMark({ id: 'us', at: check.at, where: 'inbox' });
    expect((await box()).placement?.where).toBe('inbox');
    const report = lettersCount(app.ctx.db);
    expect(report).toContain('mail.example, ящик us');
    expect(report).toContain('«Входящие» (копия письма');
    expect(report).not.toContain('Чего данные не покажут');
    await expect(api.placementMark({ id: 'us', at: 'never', where: 'spam' })).rejects.toThrow('нет');
  });

  it('a lead whose letter was skipped or sent is closed for the writers (14.11: their drafts vanished in ingest)', async () => {
    const { svc, lead, task } = await setup();
    expect(svc.decidedFor(lead.id)).toBeNull();
    svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false);
    const item = (await app.client(agentsContract).outbox()).find((i) => i.leadId === lead.id)!;
    expect(svc.decidedFor(lead.id)).toBeNull();
    svc.skip(item.id);
    expect(svc.decidedFor(lead.id)).toMatch(/снято при проверке/);
    expect(svc.ingest(task.id, 'us', draft(lead.id, 'Another try', GOOD), () => false)).toBe(0);
  });
  it('a practice draft taken off after review leaves the lead open for a real letter (16.11)', async () => {
    const { svc, lead, task } = await setup();
    svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false);
    const item = (await app.client(agentsContract).outbox()).find((i) => i.leadId === lead.id)!;
    app.ctx.db.prepare('UPDATE agent_outbox SET issues = ? WHERE id = ?').run(PRACTICE_MARK, item.id);
    svc.skip(item.id);
    expect(svc.decidedFor(lead.id)).toBeNull();
    expect(svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false)).toBe(1);
  });
  it('an English letter loses its long dashes (16.11)', () => {
    expect(usDashes('so customers order themselves — $129, usually in 1–2 days.')).toBe('so customers order themselves, for $129, usually in 1–2 days.');
    expect(usDashes('while I am there — $39')).toBe('while I am there, for $39');
    expect(usDashes('the site — and the menu')).toBe('the site, and the menu');
    expect(usDashes('in 1–2 days')).toBe('in 1–2 days');
    expect(usDashes('so clients book themselves for $129, usually')).toBe('so clients book themselves, for $129, usually');
    expect(usDashes('at the price, for $129')).toBe('at the price, for $129');
  });
});

describe('the balance of the office (2026-12-09)', () => {
  it('takes no drafts for a mailbox whose password this computer cannot read, and takes them again once it is typed here', async () => {
    const { api, svc } = await setup();
    await api.mailboxVerify({ region: 'us' });
    agentsService(app.ctx).setMeta('autorun', '1');
    // saved on another computer: the store gives nothing back here (a kept answer lasts ten minutes)
    app.ctx.secrets.clear('mail.pass.us');
    app.clock.set('2026-10-15T14:11:00Z');
    expect(svc.draftRoom('us')).toMatchObject({ room: 0, reason: NO_PASSWORD_HERE });
    // the day's circle has run (the setup's letters task is today's) and the writer is free, yet nobody is woken
    app.ctx.db.prepare("UPDATE agent_tasks SET status = 'done'").run();
    expect(svc.shifts.nudge()).toBe(0);
    // the password typed again on this computer: after the check the writer works again at once
    await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 5, enabled: true, password: 'app pass word' });
    await api.mailboxVerify({ region: 'us' });
    expect(svc.draftRoom('us').room).toBe(5);
    expect(svc.shifts.nudge()).toBe(1);
  });

  it('leaves released letters in the queue on a computer that cannot read the mailbox password: no attempt every minute', async () => {
    const { api, sent, svc, lead, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    await api.mailboxAuto({ region: 'us', on: true });
    svc.ingest(task.id, 'us', draft(lead.id, 'A website for Cafe One', GOOD), () => false);
    await api.outboxRelease({ id: (await api.outbox())[0]!.id });
    // the travel computer: the password was saved at home, the letters are released here and go out from home
    app.ctx.secrets.clear('mail.pass.us');
    app.clock.set('2026-10-15T14:11:00Z');
    const warn = vi.spyOn(app.ctx.log, 'warn');
    expect(await svc.tick()).toBe(0);
    expect(sent).toHaveLength(0);
    expect((await api.outbox())[0]!.status).toBe('ready');
    expect(warn.mock.calls.filter(([m]) => String(m).includes('autosend'))).toHaveLength(0);
  });

  it('decrypts a password this computer cannot read once per ten minutes, not on every list or reply round', async () => {
    const { svc } = await setup();
    app.ctx.secrets.clear('mail.pass.us');
    app.clock.set('2026-10-15T14:11:00Z'); // past the answer kept from the setup
    const get = vi.spyOn(app.ctx.secrets, 'get');
    for (let i = 0; i < 5; i += 1) {
      expect(svc.boxes.list().find((m) => m.id === 'us')?.hasPassword).toBe(false);
      expect(svc.boxes.readable()).toEqual([]);
    }
    expect(get.mock.calls.filter(([key]) => key === 'mail.pass.us')).toHaveLength(1);
  });

  it('lets a writer that found no leads rest until a new lead comes, instead of asking it again every three hours', async () => {
    const { api, leads, svc, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    const s = agentsService(app.ctx);
    s.setMeta('autorun', '1');
    // the writer's starting tasks are done: it is free
    app.ctx.db.prepare("UPDATE agent_tasks SET status = 'done' WHERE agent_id = (SELECT agent_id FROM agent_tasks WHERE id = ?)").run(task.id);
    s.setTaskState(task.id, 'waiting', '**Письма США**\n\nСегодня писем не готовлю: в очереди нет подходящих лидов.');
    expect(svc.shifts.nudge()).toBe(0);
    app.clock.set('2026-10-15T17:30:00Z');
    expect(svc.shifts.nudge()).toBe(0); // three and a half hours later there is still nobody new to write to
    await leads.create({ name: 'Cafe Two', channel: 'email', contact: 'two@example.com', city: 'Austin, TX', niche: 'cafe', language: 'en', url: '' });
    expect(svc.shifts.nudge()).toBe(1);
  });

  it('wakes a writer as before when its last run wrote letters', async () => {
    const { api, svc, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    const s = agentsService(app.ctx);
    s.setMeta('autorun', '1');
    app.ctx.db.prepare("UPDATE agent_tasks SET status = 'done' WHERE agent_id = (SELECT agent_id FROM agent_tasks WHERE id = ?)").run(task.id);
    s.setTaskState(task.id, 'waiting', '## Лид #1: Cafe One\n**Тема:** a website for cafe one');
    expect(svc.shifts.nudge()).toBe(1);
  });

  it('gives the next letters although the last ones were rated «плохо»: a remark is a lesson, not a ban (16.12)', async () => {
    const { api, svc, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    const s = agentsService(app.ctx);
    s.setMeta('autorun', '1');
    const free = () => app.ctx.db.prepare("UPDATE agent_tasks SET status = 'done', result = '## Лид #1: Cafe One' WHERE status IN ('queued', 'running', 'waiting')").run();
    free();
    expect(svc.shifts.nudge()).toBe(1);
    const first = app.ctx.db.prepare('SELECT id, agent_id AS agentId FROM agent_tasks ORDER BY id DESC LIMIT 1').get() as { id: number; agentId: number };
    s.addFeedback(first.agentId, first.id, 'bad', 'сцена не про их дело');
    free();
    // forty minutes after a run that met leads, not three hours; and it is a new task, not the rejected one again
    app.clock.set('2026-10-15T14:30:00Z');
    expect(svc.shifts.nudge()).toBe(0);
    app.clock.set('2026-10-15T14:45:00Z');
    expect(svc.shifts.nudge()).toBe(1);
    const second = app.ctx.db.prepare('SELECT id, status FROM agent_tasks ORDER BY id DESC LIMIT 1').get() as { id: number; status: string };
    expect(second.id).toBeGreaterThan(first.id);
    expect(second.status).toBe('queued');
    expect(task.id).toBeLessThan(first.id);
  });

  it('says that a writer stands when its mailbox is free and leads wait, and takes it back once it works', async () => {
    const { api, svc, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    const s = agentsService(app.ctx);
    s.setMeta('autorun', '1');
    const stands = () => app.ctx.health.broken().filter((b) => b.job === 'writer.us');
    app.ctx.db.prepare("UPDATE agent_tasks SET status = 'done' WHERE agent_id = (SELECT agent_id FROM agent_tasks WHERE id = ?)").run(task.id);
    s.setTaskState(task.id, 'done', '## Лид #1: Cafe One');
    app.clock.set('2026-10-15T22:00:00Z');
    svc.shifts.watch();
    expect(stands()).toHaveLength(0); // eight hours: a night is not a standstill
    app.clock.set('2026-10-16T03:00:00Z');
    svc.shifts.watch();
    expect(stands()[0]!.lastError).toContain('13 ч ни одного письма');
    expect(stands()[0]!.lastError).toContain('1 лидов');
    s.setTaskState(task.id, 'done', '## Лид #1: Cafe One');
    svc.shifts.watch();
    expect(stands()).toHaveLength(0);
  });
});

describe('a draft sent back to its writer (17.12)', () => {
  it('frees the lead, keeps the remark for the writer, and forgets it once the letter is written again', async () => {
    const { api, leads, svc, lead, task } = await setup();
    await api.mailboxVerify({ region: 'us' });
    const s = agentsService(app.ctx);
    svc.ingest(task.id, 'us', draft(lead.id, 'a website for cafe one', GOOD), () => false);
    s.setTaskState(task.id, 'waiting', draft(lead.id, 'a website for cafe one', GOOD));
    await leads.update({ id: lead.id, patch: { status: 'new' } });
    const [row] = await api.outbox();
    expect(await api.outboxRewrite({ id: row!.id, note: 'сцена не про кофейню' })).toEqual([]);
    expect((await leads.get({ id: lead.id })).lead.status).toBe('queued');
    expect(svc.decidedFor(lead.id)).toBeNull();
    expect(svc.rewrites().get(lead.id)).toBe('сцена не про кофейню');
    expect(s.task(task.id).status).toBe('done'); // nothing of it waits any more
    expect(s.brief(s.task(task.id).agentId)).toContain('сцена не про кофейню');
    await expect(api.outboxRewrite({ id: row!.id, note: '' })).rejects.toThrow(/ушло или снято/);

    svc.ingest(task.id, 'us', draft(lead.id, 'a website for cafe one', GOOD), () => false);
    expect(svc.rewrites().size).toBe(0);
    expect(await api.outbox()).toHaveLength(1);
  });

  it('marks words in quotes that no check has seen on the site, and talk of «the check»', async () => {
    const { api, leads, svc, lead, task } = await setup();
    await leads.update({ id: lead.id, patch: { notes: 'site-check видно broken_links: «Gift Cards» → /gift' } });
    const text = (q: string) => `Hi,\n\nThe "${q}" link on example.com opens an error page.\n\nShall I take care of it?`;
    svc.ingest(task.id, 'us', draft(lead.id, 'gift cards on example.com', text('/gift-cards')), () => false);
    expect((await api.outbox())[0]!.issues.join(' ')).toContain('цитирует «/gift-cards»');
    svc.ingest(task.id, 'us', draft(lead.id, 'gift cards on example.com', `${text('Gift Cards')} The check reported it.`), () => false);
    const issues = (await api.outbox())[0]!.issues.join(' ');
    expect(issues).not.toContain('цитирует');
    expect(issues).toContain('рассказывает о «проверке»');
  });
});
