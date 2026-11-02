/**
 * Outgoing letters. Two mailboxes (us = Proton, pl = Outlook), a queue of finished drafts and an autosender that obeys
 * the same limits as a human would: the daily limits of the leads module, a warm-up ramp, working hours, a pause between
 * letters, one letter per lead and a circuit breaker that switches the autosender off after repeated failures.
 * The password of a mailbox is typed by the owner into the encrypted secret store; it never passes through here as text
 * the renderer can read back.
 */
import nodemailer from 'nodemailer';
import type { SecretKey } from '@shared/secrets';
import { DeskError } from '@shared/ipc';
import { truncate } from '@shared/text';
import type { AppContext } from '@main/core/context';
import { leadsService } from '../leads/main';
import type { AgentsService } from './service';
import { lintDraft, splitDrafts } from './letter-style';
import { levelOf, XP_EVENTS } from './levels';
import type { Region } from './outbox-types';

export type { Region };
export const REGIONS: Region[] = ['us', 'pl'];

import type { MailboxInfo, OutboxItem } from './outbox-types';
export type { MailboxInfo, OutboxItem };

export interface MailboxSave {
  region: Region;
  preset?: string | undefined;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  fromName: string;
  fromEmail: string;
  perDay: number;
  enabled: boolean;
  password?: string | undefined;
}

export const PRESETS: Record<string, { host: string; port: number; secure: boolean; note: string }> = {
  proton: { host: '127.0.0.1', port: 1025, secure: false, note: 'Proton Mail Bridge на этом компьютере (нужен платный план Proton и запущенный Bridge); логин и пароль берутся из Bridge, не от сайта' },
  outlook: { host: 'smtp-mail.outlook.com', port: 587, secure: false, note: 'Outlook.com: нужен пароль приложения (включи двухэтапную проверку в аккаунте Microsoft)' },
  gmail: { host: 'smtp.gmail.com', port: 465, secure: true, note: 'Gmail: пароль приложения (двухэтапная проверка включена)' },
  custom: { host: '', port: 587, secure: false, note: 'любой SMTP: хост, порт, логин, пароль' },
};

interface Mailer {
  sendMail(message: { from: string; to: string; subject: string; text: string; headers?: Record<string, string> }): Promise<unknown>;
  verify(): Promise<unknown>;
}
export interface MailerConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}
type MailerFactory = (cfg: MailerConfig) => Mailer;

const defaultFactory: MailerFactory = (cfg) =>
  nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    // Proton Bridge talks from localhost with its own certificate
    ...(cfg.host === '127.0.0.1' || cfg.host === 'localhost' ? { tls: { rejectUnauthorized: false } } : {}),
  }) as unknown as Mailer;

let factory: MailerFactory = defaultFactory;
/** Tests plug a fake mailer in here. */
export function setMailerFactory(f: MailerFactory | null): void {
  factory = f ?? defaultFactory;
}

const passKey = (region: Region) => `mail.pass.${region}` as SecretKey;
const MAX_FAILS = 3;
const MIN_GAP_MIN = 5;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

/** Weekday and hour in Warsaw (the owner's clock), whatever the machine's own zone. */
function warsaw(now: Date): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(now);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  return { weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd), hour };
}

/** US mornings are evenings in Warsaw: the USA mailbox works 15:00–22:00 Warsaw time, the Polish one 09:00–17:00. */
const WINDOWS: Record<Region, [number, number]> = { us: [15, 22], pl: [9, 17] };
export const windowText = (region: Region): string => `пн–пт, ${WINDOWS[region][0]}:00–${WINDOWS[region][1]}:00 по Варшаве`;

export function inWindow(region: Region, now: Date): boolean {
  const { weekday, hour } = warsaw(now);
  return weekday >= 1 && weekday <= 5 && hour >= WINDOWS[region][0] && hour < WINDOWS[region][1];
}

/** The footer comes back from the model on one line with slashes: put it on separate lines as in a real letter. */
export function tidyBody(text: string): string {
  return text
    .replace(/(Lulu, madetobetouched) \/ (https:\/\/madetobetouched\.pages\.dev) \/ (ul\. Przykładowa 1, 00-001 Wrocław, Poland) \/ (If you'd rather not hear from me, reply "no" and I won't write again\.)/g, '$1\n$2\n$3\n\n$4')
    .replace(/\n-{3,}\s*$/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export interface ParsedDraft {
  leadId: number;
  subject: string;
  body: string;
  channel: string;
}

/** One block of a writer's answer → the structured letter, or null when it is not a sendable e-mail. */
export function parseDraft(block: { heading: string; body: string }): ParsedDraft | null {
  const id = /Лид\s*#(\d+)/.exec(block.heading)?.[1];
  if (!id) return null;
  const channel = (/\*\*Канал:\*\*\s*([^\n*]+)/i.exec(block.body)?.[1] ?? '').trim().toLowerCase();
  const subject = (/\*\*Тема:\*\*\s*([^\n]+)/i.exec(block.body)?.[1] ?? '').trim();
  const at = block.body.search(/\*\*Текст:\*\*/i);
  if (at < 0) return null;
  const body = tidyBody(block.body.slice(at).replace(/^\*\*Текст:\*\*\s*/i, ''));
  if (!subject || /^не нужна|^\(?не нужн/i.test(subject) || !body) return null;
  return { leadId: Number(id), subject, body, channel };
}

interface MailboxRow {
  region: Region;
  preset: string;
  host: string;
  port: number;
  secure: number;
  user: string;
  from_name: string;
  from_email: string;
  per_day: number;
  enabled: number;
  auto: number;
  verified_at: string | null;
  last_error: string;
  fails: number;
}

interface OutboxRow {
  id: number;
  region: Region;
  lead_id: number;
  task_id: number | null;
  to_addr: string;
  subject: string;
  body: string;
  status: OutboxItem['status'];
  issues: string;
  error: string;
  created_at: string;
  sent_at: string | null;
}

export class OutboxService {
  constructor(
    private readonly ctx: AppContext,
    private readonly svc: AgentsService,
  ) {}

  private get db() {
    return this.ctx.db;
  }

  private now(): string {
    return this.ctx.clock.now().toISOString();
  }

  private note(text: string): void {
    this.svc.decide('autorun', 'fire', null, null, text);
  }

  private row(region: Region): MailboxRow {
    const d = region === 'us' ? { preset: 'proton', ...PRESETS['proton']!, perDay: 5 } : { preset: 'outlook', ...PRESETS['outlook']!, perDay: 3 };
    this.db.prepare('INSERT OR IGNORE INTO agent_mailboxes (region, preset, host, port, secure, per_day) VALUES (?, ?, ?, ?, ?, ?)').run(region, d.preset, d.host, d.port, d.secure ? 1 : 0, d.perDay);
    return this.db.prepare('SELECT * FROM agent_mailboxes WHERE region = ?').get(region) as MailboxRow;
  }

  private sentToday(region: Region): number {
    const day = this.now().slice(0, 10);
    return (this.db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE region = ? AND status = 'sent' AND substr(sent_at, 1, 10) = ?").get(region, day) as { n: number }).n;
  }

  /** Warm-up: 2 letters on the first day, one more every two days, never above the owner's own cap. */
  /** The writer of this region: its layer is a ceiling over the owner's own cap. */
  private writerLayerCap(region: Region): number {
    const slug = region === 'us' ? 'letters' : 'letters-pl';
    const agent = this.svc.overview().find((a) => a.slug === slug);
    return agent ? levelOf(agent).layer.letters : 2;
  }

  private writerId(region: Region): number | null {
    return this.svc.overview().find((a) => a.slug === (region === 'us' ? 'letters' : 'letters-pl'))?.id ?? null;
  }

  private capToday(region: Region, perDay: number): number {
    const first = this.db.prepare("SELECT MIN(sent_at) AS t FROM agent_outbox WHERE region = ? AND status = 'sent'").get(region) as { t: string | null };
    const days = first.t ? Math.floor((this.ctx.clock.now().getTime() - new Date(first.t).getTime()) / 86_400_000) : 0;
    return Math.min(perDay, 2 + Math.floor(days / 2), this.writerLayerCap(region));
  }

  mailboxes(): MailboxInfo[] {
    return REGIONS.map((region) => {
      const r = this.row(region);
      return {
        region,
        preset: r.preset,
        host: r.host,
        port: r.port,
        secure: r.secure === 1,
        user: r.user,
        fromName: r.from_name,
        fromEmail: r.from_email,
        perDay: r.per_day,
        capToday: this.capToday(region, r.per_day),
        sentToday: this.sentToday(region),
        enabled: r.enabled === 1,
        auto: r.auto === 1,
        verifiedAt: r.verified_at,
        lastError: r.last_error,
        hasPassword: this.ctx.secrets.get(passKey(region)) !== null,
        window: windowText(region),
      };
    });
  }

  saveMailbox(input: MailboxSave): MailboxInfo[] {
    this.row(input.region);
    const changedAccess = this.db.prepare('SELECT host, port, secure, user FROM agent_mailboxes WHERE region = ?').get(input.region) as { host: string; port: number; secure: number; user: string };
    this.db
      .prepare('UPDATE agent_mailboxes SET preset = ?, host = ?, port = ?, secure = ?, user = ?, from_name = ?, from_email = ?, per_day = ?, enabled = ? WHERE region = ?')
      .run(input.preset ?? 'custom', input.host.trim(), input.port, input.secure ? 1 : 0, input.user.trim(), input.fromName.trim() || 'Lulu', input.fromEmail.trim(), input.perDay, input.enabled ? 1 : 0, input.region);
    if (input.password) this.ctx.secrets.set(passKey(input.region), input.password);
    // other access data or a new password: the connection must be checked again, and the autosender stops until it is
    if (input.password || changedAccess.host !== input.host.trim() || changedAccess.port !== input.port || changedAccess.user !== input.user.trim() || changedAccess.secure !== (input.secure ? 1 : 0)) {
      this.db.prepare("UPDATE agent_mailboxes SET verified_at = NULL, auto = 0, fails = 0, last_error = '' WHERE region = ?").run(input.region);
    }
    if (!input.enabled) this.db.prepare('UPDATE agent_mailboxes SET auto = 0 WHERE region = ?').run(input.region);
    return this.mailboxes();
  }

  clearPassword(region: Region): MailboxInfo[] {
    this.ctx.secrets.clear(passKey(region));
    this.db.prepare("UPDATE agent_mailboxes SET verified_at = NULL, auto = 0 WHERE region = ?").run(region);
    return this.mailboxes();
  }

  /** The autosender may be switched on only for a mailbox whose connection was checked. */
  setAuto(region: Region, on: boolean): MailboxInfo[] {
    const r = this.row(region);
    if (on && (!r.enabled || !r.verified_at)) throw new DeskError('CONFLICT', 'сначала включи ящик и проверь соединение');
    this.db.prepare('UPDATE agent_mailboxes SET auto = ?, fails = 0 WHERE region = ?').run(on ? 1 : 0, region);
    this.note(on ? `автоотправка ${region === 'us' ? 'США' : 'Польши'} включена` : `автоотправка ${region === 'us' ? 'США' : 'Польши'} выключена`);
    return this.mailboxes();
  }

  private mailer(region: Region): { mailer: Mailer; row: MailboxRow } {
    const row = this.row(region);
    const pass = this.ctx.secrets.get(passKey(region));
    if (!row.host || !row.user || !row.from_email) throw new DeskError('VALIDATION', 'заполни хост, логин и адрес отправителя');
    if (!pass) throw new DeskError('VALIDATION', 'пароль ящика не введён');
    return { mailer: factory({ host: row.host, port: row.port, secure: row.secure === 1, user: row.user, pass }), row };
  }

  /** Opens the connection and logs in; sends nothing. */
  async verify(region: Region): Promise<MailboxInfo[]> {
    try {
      await this.mailer(region).mailer.verify();
      this.db.prepare("UPDATE agent_mailboxes SET verified_at = ?, last_error = '', fails = 0 WHERE region = ?").run(this.now(), region);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.db.prepare('UPDATE agent_mailboxes SET verified_at = NULL, auto = 0, last_error = ? WHERE region = ?').run(truncate(message, 300), region);
      if (e instanceof DeskError) throw e;
    }
    return this.mailboxes();
  }

  /** A test letter to an address the owner names (usually his own). Not counted anywhere. */
  async testSend(region: Region, to: string): Promise<{ ok: true }> {
    if (!EMAIL.test(to)) throw new DeskError('VALIDATION', 'нужен адрес получателя');
    const { mailer, row } = this.mailer(region);
    await mailer.sendMail({ from: `${row.from_name} <${row.from_email}>`, to, subject: 'REVERSE: проверка ящика', text: `Это тестовое письмо из REVERSE. Ящик ${region === 'us' ? 'США' : 'Польши'} работает.\n\n${row.from_name}` });
    return { ok: true };
  }

  items(status?: OutboxItem['status']): OutboxItem[] {
    const rows = (status
      ? this.db.prepare('SELECT * FROM agent_outbox WHERE status = ? ORDER BY id DESC LIMIT 200').all(status)
      : this.db.prepare("SELECT * FROM agent_outbox ORDER BY CASE status WHEN 'ready' THEN 0 WHEN 'held' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, id DESC LIMIT 200").all()) as OutboxRow[];
    const lead = this.db.prepare('SELECT name FROM leads WHERE id = ?');
    return rows.map((r) => ({
      id: r.id,
      region: r.region,
      leadId: r.lead_id,
      leadName: (lead.get(r.lead_id) as { name: string } | undefined)?.name ?? `лид #${r.lead_id}`,
      to: r.to_addr,
      subject: r.subject,
      body: r.body,
      status: r.status,
      issues: r.issues ? r.issues.split('\n') : [],
      error: r.error,
      createdAt: r.created_at,
      sentAt: r.sent_at,
    }));
  }

  /** The finished drafts of a letter writer's task go into the queue (e-mail only; the rest stay as text for hand work). */
  ingest(taskId: number, region: Region, text: string, brandHit: (t: string) => boolean): number {
    const leads = leadsService(this.ctx);
    let added = 0;
    for (const block of splitDrafts(text)) {
      const d = parseDraft(block);
      if (!d) continue;
      let lead;
      try {
        lead = leads.get(d.leadId);
      } catch {
        continue;
      }
      if (lead.channel !== 'email' || lead.doNotContact || lead.emailState === 'bad') continue;
      if ((region === 'pl') !== (lead.language === 'pl')) continue;
      const to = EMAIL.exec(lead.contact)?.[0];
      if (!to) continue;
      const issues = lintDraft({ heading: block.heading, body: `**Канал:** email\n**Тема:** ${d.subject}\n**Текст:**\n${d.body}` }, region);
      if (brandHit(`${d.subject}\n${d.body}`)) issues.push('в письме слова из мира бренда');
      const existing = this.db.prepare('SELECT id, status FROM agent_outbox WHERE lead_id = ?').get(lead.id) as { id: number; status: string } | undefined;
      if (existing && (existing.status === 'sent' || existing.status === 'skipped')) continue;
      const status = issues.length ? 'held' : 'ready';
      if (existing) {
        this.db.prepare('UPDATE agent_outbox SET region = ?, task_id = ?, to_addr = ?, subject = ?, body = ?, status = ?, issues = ?, error = ?, created_at = ? WHERE id = ?').run(region, taskId, to, d.subject, d.body, status, issues.join('\n'), '', this.now(), existing.id);
      } else {
        this.db.prepare('INSERT INTO agent_outbox (region, lead_id, task_id, to_addr, subject, body, status, issues, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(region, lead.id, taskId, to, d.subject, d.body, status, issues.join('\n'), this.now());
      }
      added += 1;
    }
    if (added > 0) this.svc.appendLog(taskId, `в очередь отправки добавлено писем: ${added}`, 'result');
    return added;
  }

  skip(id: number): OutboxItem[] {
    this.db.prepare("UPDATE agent_outbox SET status = 'skipped' WHERE id = ? AND status IN ('ready', 'held', 'failed')").run(id);
    this.closeTask(id);
    return this.items();
  }

  /** Releases a held draft for the autosender after the owner read it. */
  release(id: number): OutboxItem[] {
    this.db.prepare("UPDATE agent_outbox SET status = 'ready', issues = '' WHERE id = ? AND status IN ('held', 'failed')").run(id);
    return this.items();
  }

  private closeTask(outboxId: number): void {
    const t = this.db.prepare('SELECT task_id FROM agent_outbox WHERE id = ?').get(outboxId) as { task_id: number | null } | undefined;
    if (!t?.task_id) return;
    const open = (this.db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE task_id = ? AND status IN ('ready', 'held', 'failed')").get(t.task_id) as { n: number }).n;
    if (open > 0) return;
    try {
      if (this.svc.task(t.task_id).status === 'waiting') this.svc.setTask(t.task_id, 'done');
    } catch {
      // the task is gone or already finished
    }
  }

  /** Sends one queued letter. `byHand` = the owner pressed the button, so the working-hours window and the pause do not apply. */
  async send(id: number, byHand = true): Promise<OutboxItem[]> {
    const item = this.db.prepare('SELECT * FROM agent_outbox WHERE id = ?').get(id) as OutboxRow | undefined;
    if (!item) throw new DeskError('NOT_FOUND', 'письма нет в очереди');
    if (item.status === 'sent') throw new DeskError('CONFLICT', 'письмо уже отправлено');
    const leads = leadsService(this.ctx);
    const lead = leads.get(item.lead_id);
    if (lead.doNotContact || lead.emailState === 'bad' || !['new', 'queued', 'paused', 'lost'].includes(lead.status)) {
      this.db.prepare("UPDATE agent_outbox SET status = 'skipped', error = ? WHERE id = ?").run(lead.doNotContact ? 'лид просил не писать' : lead.emailState === 'bad' ? 'адрес не существует' : `лид уже ${lead.status}`, id);
      this.closeTask(id);
      throw new DeskError('CONFLICT', 'этому лиду писать нельзя: письмо снято с очереди');
    }
    const meter = leads.snapshot().meters.find((m) => m.channel === 'email');
    if (meter && meter.sent >= meter.limit) throw new DeskError('LIMIT', 'дневной лимит писем по e-mail исчерпан');
    const { mailer, row } = this.mailer(item.region);
    try {
      await mailer.sendMail({
        from: `${row.from_name} <${row.from_email}>`,
        to: item.to_addr,
        subject: item.subject,
        text: item.body,
        headers: item.region === 'us' ? { 'List-Unsubscribe': `<mailto:${row.from_email}?subject=unsubscribe>` } : {},
      });
    } catch (e) {
      const message = truncate(e instanceof Error ? e.message : String(e), 300);
      this.db.prepare("UPDATE agent_outbox SET status = 'failed', error = ? WHERE id = ?").run(message, id);
      const fails = row.fails + 1;
      this.db.prepare('UPDATE agent_mailboxes SET fails = ?, last_error = ?, auto = CASE WHEN ? >= ? THEN 0 ELSE auto END WHERE region = ?').run(fails, message, fails, MAX_FAILS, item.region);
      if (fails >= MAX_FAILS) this.note(`автоотправка ${item.region === 'us' ? 'США' : 'Польши'} остановлена: ${MAX_FAILS} сбоя подряд (${message})`);
      throw new DeskError('INTERNAL', `не отправилось: ${message}`);
    }
    this.db.prepare("UPDATE agent_outbox SET status = 'sent', sent_at = ?, error = '' WHERE id = ?").run(this.now(), id);
    this.db.prepare('UPDATE agent_mailboxes SET fails = 0, last_error = ? WHERE region = ?').run('', item.region);
    try {
      leads.markSent(lead.id, 'initial', null, null);
    } catch (e) {
      this.ctx.log.warn('outbox: the letter went but the lead could not be marked', e);
    }
    const writer = this.writerId(item.region);
    if (writer !== null) this.svc.addXp(writer, XP_EVENTS.sent, `письмо отправлено: ${lead.name}`, `sent:${id}`);
    this.closeTask(id);
    void byHand;
    return this.items();
  }

  /** Real results of the world, a day or a week after the letter: an answer, a call and a deal add experience to the writer; a dead address takes some. Each event once. */
  awardOutcomes(): number {
    let n = 0;
    const rows = this.db.prepare("SELECT o.id, o.region, o.lead_id, l.name, l.status, l.email_state AS emailState FROM agent_outbox o JOIN leads l ON l.id = o.lead_id WHERE o.status = 'sent'").all() as { id: number; region: Region; lead_id: number; name: string; status: string; emailState: string }[];
    for (const r of rows) {
      const writer = this.writerId(r.region);
      if (writer === null) continue;
      const before = (this.db.prepare('SELECT COUNT(*) AS n FROM agent_xp WHERE agent_id = ?').get(writer) as { n: number }).n;
      if (['replied', 'call', 'won'].includes(r.status)) this.svc.addXp(writer, XP_EVENTS.replied, `ответил: ${r.name}`, `replied:${r.lead_id}`);
      if (['call', 'won'].includes(r.status)) this.svc.addXp(writer, XP_EVENTS.call, `созвон: ${r.name}`, `call:${r.lead_id}`);
      if (r.status === 'won') this.svc.addXp(writer, XP_EVENTS.won, `сделка: ${r.name}`, `won:${r.lead_id}`);
      if (r.emailState === 'bad') this.svc.addXp(writer, XP_EVENTS.bounce, `адрес не существует: ${r.name}`, `bounce:${r.lead_id}`);
      const after = (this.db.prepare('SELECT COUNT(*) AS n FROM agent_xp WHERE agent_id = ?').get(writer) as { n: number }).n;
      n += after - before;
    }
    return n;
  }

  /** One minute of the autosender: at most one letter per region, only inside working hours, with a pause between letters. */
  async tick(): Promise<number> {
    let sent = 0;
    const now = this.ctx.clock.now();
    this.awardOutcomes();
    for (const region of REGIONS) {
      const r = this.row(region);
      if (!r.auto || !r.enabled || !r.verified_at) continue;
      if (!inWindow(region, now)) continue;
      if (this.sentToday(region) >= this.capToday(region, r.per_day)) continue;
      const last = this.db.prepare("SELECT MAX(sent_at) AS t FROM agent_outbox WHERE region = ? AND status = 'sent'").get(region) as { t: string | null };
      if (last.t && now.getTime() - new Date(last.t).getTime() < (MIN_GAP_MIN + (this.sentToday(region) % 4)) * 60_000) continue;
      const next = this.db.prepare("SELECT id FROM agent_outbox WHERE region = ? AND status = 'ready' ORDER BY id LIMIT 1").get(region) as { id: number } | undefined;
      if (!next) continue;
      try {
        await this.send(next.id, false);
        sent += 1;
      } catch (e) {
        this.ctx.log.warn(`outbox: autosend ${region} failed`, e);
      }
    }
    return sent;
  }
}
