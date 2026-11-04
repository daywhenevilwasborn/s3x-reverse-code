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
import { imapOf } from './inbox';
import { lintDraft, splitDrafts, withUsFooter } from './letter-style';
import { levelOf, mayGoUnseen, TRUST_WINDOW, XP_EVENTS } from './levels';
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

/**
 * Warm-up of a mailbox (decided 2026-11-03): days since the first letter it sent → letters a day. A free proton.me address
 * stays at 25 at most; more needs an own domain. The owner's cap and the brake on bounces still apply on top.
 */
export const WARMUP: readonly [number, number][] = [
  [0, 6],
  [3, 10],
  [7, 15],
  [14, 20],
  [21, 25],
];
export function warmupCap(days: number): number {
  let cap = WARMUP[0]![1];
  for (const [from, n] of WARMUP) if (days >= from) cap = n;
  return cap;
}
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
    // the recipe's own list of skipped leads («Пропущено без письма:») can land between the text and the footer (04.11)
    .replace(/\n\s*Пропущено(?: без письма)?:[\s\S]*?(?=\n\s*Lulu, madetobetouched|$)/, '')
    // a writer's report after the letter («---», «**Что сделано:**») is not part of it
    .replace(/\n\s*(?:-{3,}|\*{3,}|_{3,})[\s\S]*$/, '')
    .replace(/\n\s*\*\*(?:Итог|Сделано|Что сделано|Осталось|Что осталось|Ждёт решения)[\s\S]*$/, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export interface ParsedDraft {
  leadId: number;
  name: string;
  subject: string;
  body: string;
  channel: string;
}

/** Pre-review: what the reviewer must check with own eyes, because the site check cannot know it. */
export function reviewFlags(screenDetail: string, notes: string): string[] {
  let problems: string[] = [];
  try {
    problems = (JSON.parse(screenDetail || '{}') as { problems?: string[] }).problems ?? [];
  } catch {
    problems = [];
  }
  const out: string[] = [];
  if (problems.some((p) => p === 'parked' || p === 'unreachable')) out.push('ПРОВЕРИТЬ В КАРТАХ: сайт не открывается или домен припаркован — работает ли бизнес, не сменил ли название');
  if (/\bclosed\b|закрыт/i.test(notes)) out.push('ПРОВЕРИТЬ В КАРТАХ: в заметках лида есть «closed»');
  if (problems.includes('no_booking')) out.push('ПРОВЕРИТЬ НА САЙТЕ: правда ли нет записи/заказа (магазин или запись может быть на внешней платформе)');
  return out;
}

/**
 * Facts the letter states that the site check contradicts. A writer working on three leads at once mixes them up
 * («your website does not load» to a site that opens); such a letter must never go out as it is.
 */
export function factFlags(screenDetail: string, text: string): string[] {
  let d: { problems?: string[]; reachable?: boolean } = {};
  try {
    d = JSON.parse(screenDetail || '{}') as typeof d;
  } catch {
    d = {};
  }
  const problems = d.problems ?? [];
  const out: string[] = [];
  const down = problems.includes('unreachable') || problems.includes('parked');
  if (d.reachable && !down && /(?:does ?n[o']t|did ?n[o']t|won'?t|is ?n[o']t|not) load|not loading|inaccessible|can'?t be reached|(?:site|website) (?:is )?down\b/i.test(text))
    out.push('ЛОЖЬ: письмо говорит, что сайт не открывается, а проверка его открыла');
  if (!problems.includes('no_booking') && /(?:could ?n[o']t|can'?t|cannot|no way to)(?: find a way to)? (?:book|order)|no (?:online )?(?:booking|ordering)\b/i.test(text))
    out.push('ЛОЖЬ: письмо говорит, что нет записи/заказа, а проверка их нашла');
  if (!problems.includes('cert') && !problems.includes('no_https') && /certificate|security warning|not secure/i.test(text))
    out.push('ЛОЖЬ: письмо говорит о предупреждении безопасности, а проверка его не нашла');
  if (/\*\*(?:Итог|Сделано|Осталось)|Ждёт решения|черновик|Lelouch/i.test(text)) out.push('в письмо попал отчёт агента');
  return out;
}

/** One block of a writer's answer → the structured letter, or null when it is not a sendable e-mail. */
export function parseDraft(block: { heading: string; body: string }): ParsedDraft | null {
  const id = /#(\d+)/.exec(block.heading)?.[1] ?? '0';
  // without an id the lead is found by its name in the heading («3. Peony Lake (email)»)
  const name = block.heading.replace(/^Лид\s*#\d+\s*:?\s*/, '').replace(/^\d+\.\s*/, '').replace(/\s*\((?:email|e-mail|instagram|facebook)\)\s*$/i, '').trim();
  const channel = (/\*\*Канал:\*\*\s*([^\n*]+)/i.exec(block.body)?.[1] ?? '').trim().toLowerCase();
  const subject = (/\*\*Тема:\*\*\s*([^\n]+)/i.exec(block.body)?.[1] ?? '').trim();
  const at = block.body.search(/\*\*(?:Текст|Черновик|Письмо):\*\*/i);
  if (at < 0) return null;
  const body = tidyBody(block.body.slice(at).replace(/^\*\*(?:Текст|Черновик|Письмо):\*\*\s*/i, ''));
  if (!subject || /^не нужна|^\(?не нужн/i.test(subject) || !body) return null;
  return { leadId: Number(id), name, subject, body, channel };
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

/** The issue line of a practice draft: held for review, not counted against the mailbox's day. */
export const PRACTICE_MARK = '[учебный] черновик тренировки: сам не уйдёт, только после проверки';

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

  /** The last letters of the region the owner decided on: released or sent = approved, skipped = rejected. */
  reviewed(region: Region): { approved: number; rejected: number } {
    // a letter the reviewer had to rewrite is neither the writer's success nor its failure: it does not count
    const rows = this.db.prepare("SELECT status FROM agent_outbox WHERE region = ? AND status IN ('sent', 'ready', 'skipped') AND issues NOT LIKE '%[правка Глаза]%' AND error NOT LIKE '%[правка Глаза]%' ORDER BY id DESC LIMIT ?").all(region, TRUST_WINDOW) as { status: string }[];
    const rejected = rows.filter((r) => r.status === 'skipped').length;
    return { approved: rows.length - rejected, rejected };
  }

  /** May this region's writer send without the owner's look? */
  trusted(region: Region): boolean {
    const slug = region === 'us' ? 'letters' : 'letters-pl';
    const agent = this.svc.overview().find((a) => a.slug === slug);
    return agent ? mayGoUnseen(levelOf(agent).layer.index, this.reviewed(region)) : false;
  }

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
    const now = this.ctx.clock.now().getTime();
    const days = first.t ? Math.floor((now - new Date(first.t).getTime()) / 86_400_000) : 0;
    let base = warmupCap(days);
    // brake: bounces of OUR letters (sent by this mailbox) — more than 5% in a week, or any spam-filter bounce in two days, halves the day
    const since = (d: number): string => new Date(now - d * 86_400_000).toISOString();
    const sent7 = (this.db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE region = ? AND status = 'sent' AND sent_at > ?").get(region, since(7)) as { n: number }).n;
    // a bounce from an address that was never the business's own (a font author's mail scraped from the site's CSS, 04.11)
    // says nothing about how mailboxes treat us: the reviewer marks it misaddressed and the brake ignores it
    const ours = "ref_id IN (SELECT lead_id FROM agent_outbox WHERE region = ? AND status = 'sent') AND params NOT LIKE '%\"misaddressed\":true%'";
    const bounced7 = (this.db.prepare(`SELECT COUNT(*) AS n FROM activity WHERE kind = 'lead.bounced' AND at > ? AND ${ours}`).get(since(7), region) as { n: number }).n;
    const spam2 = (this.db.prepare(`SELECT COUNT(*) AS n FROM activity WHERE kind = 'lead.bounced' AND at > ? AND params LIKE '%spam_filter%' AND ${ours}`).get(since(2), region) as { n: number }).n;
    if (spam2 > 0 || (sent7 >= 10 && bounced7 / sent7 > 0.05)) base = Math.max(2, Math.floor(base / 2));
    return Math.min(perDay, base, this.writerLayerCap(region));
  }

  /**
   * How many new drafts the writer may prepare now: one day of sending, minus the letters already waiting (ready or held).
   * A mailbox that is off or not verified takes nothing, so its writer rests instead of writing letters nobody can send.
   */
  draftRoom(region: Region): { room: number; cap: number; open: number; reason: string } {
    const r = this.row(region);
    const open = (this.db.prepare(`SELECT COUNT(*) AS n FROM agent_outbox WHERE region = ? AND status IN ('ready', 'held') AND issues NOT LIKE '%${PRACTICE_MARK}%'`).get(region) as { n: number }).n;
    if (!r.enabled || !r.verified_at) return { room: 0, cap: 0, open, reason: 'ящик для этого региона не подключён или не проверен' };
    const cap = this.capToday(region, r.per_day);
    const room = Math.max(0, cap - open);
    return { room, cap, open, reason: room ? '' : `уже ждут отправки ${open} писем, а ящик сейчас берёт ${cap} в день` };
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

  /** Login for reading replies (IMAP) of an enabled, checked mailbox; null when it cannot be read. */
  imapAccess(region: Region): { host: string; port: number; secure: boolean; user: string; pass: string } | null {
    const row = this.row(region);
    const pass = this.ctx.secrets.get(passKey(region));
    const imap = imapOf(row.preset);
    if (!row.verified_at || !row.user || !pass || !imap) return null;
    return { ...imap, user: row.user, pass };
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
    let practice = false;
    try {
      practice = /учебн|тренировк/i.test(this.svc.task(taskId).title);
    } catch {
      // the task is gone: an ordinary draft
    }
    let added = 0;
    for (const block of splitDrafts(text)) {
      const d = parseDraft(block);
      if (!d) continue;
      let leadId = d.leadId;
      if (!leadId && d.name) {
        const hits = this.db.prepare('SELECT id FROM leads WHERE lower(name) = lower(?)').all(d.name) as { id: number }[];
        if (hits.length === 1) leadId = hits[0]!.id;
      }
      let lead;
      try {
        lead = leads.get(leadId);
      } catch {
        continue;
      }
      if (region === 'us') d.body = withUsFooter(d.body);
      // «blocked» = this address already bounced a letter for a reason other than «no such user»: writing again hurts the mailbox
      if (lead.channel !== 'email' || lead.doNotContact || lead.emailState === 'bad' || lead.emailState === 'blocked') continue;
      if ((region === 'pl') !== (lead.language === 'pl')) continue;
      const to = EMAIL.exec(lead.contact)?.[0];
      if (!to) continue;
      const issues = lintDraft({ heading: block.heading, body: `**Канал:** email\n**Тема:** ${d.subject}\n**Текст:**\n${d.body}` }, region, this.ctx.settings.get().outreach.fixPrices);
      if (brandHit(`${d.subject}\n${d.body}`)) issues.push('в письме слова из мира бренда');
      const detail = (this.db.prepare('SELECT screen_detail FROM leads WHERE id = ?').get(lead.id) as { screen_detail: string } | undefined)?.screen_detail ?? '';
      issues.push(...reviewFlags(detail, lead.notes), ...factFlags(detail, `${d.subject}\n${d.body}`));
      const existing = this.db.prepare('SELECT id, status FROM agent_outbox WHERE lead_id = ?').get(lead.id) as { id: number; status: string } | undefined;
      if (existing && (existing.status === 'sent' || existing.status === 'skipped')) continue;
      // a draft waits for the owner's eyes unless the writer has earned trust (⟡03 FLOW and the owner keeps approving)
      // a practice draft never goes out by itself, even from a trusted writer: the reviewer releases it or rejects it
      if (practice) issues.unshift(PRACTICE_MARK);
      const status = !issues.length && this.trusted(region) ? 'ready' : 'held';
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

  /**
   * A letters task waits for the owner only while it has a letter to decide on. One whose drafts were all sent, skipped
   * or deleted, or that wrote none at all («no leads today»), is finished: after two quiet hours it is closed, so the
   * «waiting» list shows only what really needs a «yes».
   */
  closeSettled(now: Date): number {
    const before = new Date(now.getTime() - 2 * 3_600_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT t.id FROM agent_tasks t JOIN agents a ON a.id = t.agent_id
         WHERE t.status = 'waiting' AND a.slug IN ('letters', 'letters-pl') AND t.updated_at < ?
           AND NOT EXISTS (SELECT 1 FROM agent_outbox o WHERE o.task_id = t.id AND o.status IN ('ready', 'held', 'failed'))`,
      )
      .all(before) as { id: number }[];
    for (const r of rows) {
      try {
        this.svc.appendLog(r.id, 'закрыта: открытых писем у задачи нет (отправлены, отклонены или не было лидов)', 'result');
        this.svc.setTask(r.id, 'done');
      } catch {
        // gone meanwhile
      }
    }
    return rows.length;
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
    if (lead.doNotContact || lead.emailState === 'bad' || lead.emailState === 'blocked' || !['new', 'queued', 'paused', 'lost'].includes(lead.status)) {
      this.db.prepare("UPDATE agent_outbox SET status = 'skipped', error = ? WHERE id = ?").run(lead.doNotContact ? 'лид просил не писать' : lead.emailState === 'bad' ? 'адрес не существует' : lead.emailState === 'blocked' ? 'адрес уже отбивал письмо' : `лид уже ${lead.status}`, id);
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
    this.closeSettled(now);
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
