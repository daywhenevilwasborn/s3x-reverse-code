/**
 * Outgoing letters. Up to four mailboxes per region (us, pl) with the letters spread over them, a queue of finished drafts and an autosender that obeys
 * the same limits as a human would: the daily limits of the leads module, a warm-up ramp, working hours, a pause between
 * letters, one letter per lead and a circuit breaker that switches the autosender off after repeated failures.
 * The password of a mailbox is typed by the owner into the encrypted secret store; it never passes through here as text
 * the renderer can read back.
 */
import { DeskError } from '@shared/ipc';
import { canWriteFirst } from '@shared/domain';
import { truncate } from '@shared/text';
import { extractEmail, isAcceptAll } from '@shared/email';
import { copyrightYears, doubtfulMail, ownMail } from '@shared/site-mail';
import type { AppContext } from '@main/core/context';
import { activityOf, leadsService, parseDetail, quoteOf, quotesIn, unreadFacts } from '@modules/leads/api';
import type { AgentsService } from '../service';
import { imapOf } from './imap-host';
import { countryOfCity } from '@modules/finder/api';
import { foreignCountry, likeness, LIKENESS_LIMIT, lintDraft, splitDrafts, withUsFooter } from './letter-style';
import { levelOf, mayGoUnseen, TRUST_WINDOW, XP_EVENTS } from '../cardinal/levels';
import { asMailbox, MAILBOX_IDS, regionOf, WRITER_SLUGS, writerSlug, type MailboxId, type Region } from './outbox-types';
import { forgetPassword, mailPassKey, NO_PASSWORD_HERE, passwordReadable } from './mail-reach';
import { letterTopic } from '../cardinal/letters-fate';
import type { MailboxInfo, OutboxItem } from './outbox-types';
import { mailerFor, type Mailer } from './mailer';
import { standingLetters } from '../owner-waits';
import { markedPlacement, PLACEMENTS, placementsOf, withPlacement, type Place } from './placement';
import { domainOf, plainLinkWords } from './letter-facts';
import { picturesOffered, showsWhatItSays, withPicture } from './picture-ask';
import { warmupCap, windowNow, sendSlotOf, inWindow } from './send-window';
import { withPortfolio, withTag, withoutLinks, portfolioLeft, tidySubject, usDashes, reviewFlags, notWorthWhy, factFlags, parseDraft, declinesOf, lengthIssue } from './letter-text';

export type { MailboxId, Region };
export { MAILBOX_IDS, regionOf, writerSlug };
export const REGIONS: Region[] = ['us', 'pl'];

/** when the writers' old declines were last read into the leads (OutboxService.settleOldDeclines) */
const lastDeclineSweep = new WeakMap<AppContext, number>();

export type { MailboxInfo, OutboxItem };

export interface MailboxSave {
  /** which mailbox; older callers name only the region, which is the region's first mailbox */
  id?: MailboxId | undefined;
  region?: Region | undefined;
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
  wp: { host: 'smtp.wp.pl', port: 465, secure: true, note: 'WP Poczta: в настройках ящика включи доступ для программ (IMAP/SMTP); логин = полный адрес, пароль от ящика' },
  interia: { host: 'poczta.interia.pl', port: 465, secure: true, note: 'Interia: в настройках включи доступ по IMAP/SMTP; логин = полный адрес' },
  onet: { host: 'smtp.poczta.onet.pl', port: 465, secure: true, note: 'Onet Poczta: включи доступ для программ (IMAP/SMTP) в настройках ящика; логин = полный адрес' },
  gmx: { host: 'mail.gmx.com', port: 587, secure: false, note: 'GMX (gmx.com): в настройках ящика включи POP3/IMAP («разрешить доступ»); логин = полный адрес, пароль от ящика' },
  aol: { host: 'smtp.aol.com', port: 465, secure: true, note: 'AOL: включи двухэтапную проверку и создай пароль приложения (Account Security → App password); логин = полный адрес' },
  yahoo: { host: 'smtp.mail.yahoo.com', port: 465, secure: true, note: 'Yahoo: нужен пароль приложения (Account Security → Generate app password); у новых аккаунтов его может не быть' },
  custom: { host: '', port: 587, secure: false, note: 'любой SMTP: хост, порт, логин, пароль' },
};

const passKey = mailPassKey;
const MAX_FAILS = 3;
/** agent_meta: leads whose draft was sent back (JSON, lead id → remark) */
const REWRITES = 'letters.rewrite';
/** Pause between two letters of ONE mailbox (3 minutes, plus a minute every other letter so it is not a metronome). */
const MIN_GAP_MIN = 3;
const HOLD_MS = 3 * 3_600_000;
/** The words of a writer's run that found nobody to write to (recipes.ts lettersBatch: «empty» and «exhausted»). */
const NO_LEADS = /нет подходящих лидов|не осталось лидов/;
/** The next run of a writer: soon after one that met leads, later after one that met none (an engine was down, the day was full). */
const NUDGE_AFTER_WORK_MS = 40 * 60_000;
const NUDGE_AFTER_NOTHING_MS = 3 * 3_600_000;
/** A writer with a free mailbox and leads waiting that finished nothing for this long stands, whatever the reason. */
const WRITER_STANDS_MS = 12 * 3_600_000;
/** How long such a writer rests unless new leads come (the day's circle still starts it every morning). */
const EMPTY_REST_MS = 12 * 3_600_000;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

/** How long a held draft keeps its place in the mailbox's day while it waits for the owner's look. */
export const HELD_KEEPS_PLACE_MS = 24 * 3_600_000;

/** Marks a letter the last look held: once the owner releases it, it is not looked at again. */
export const PRESEND_MARK = '[перепроверка]';
/** the same letter again to the business's other address, because the first one reached a dead box (held for the owner) */
export const RESEND_MARK = '[новый адрес]';
/** a letter the owner let go whose address then changed at the send: it waits for his «yes» to the new address (23.12) */
export const MOVED_MARK = '[адрес сменился]';

/** the connection broke after the server had the letter's text: it may have gone; a blind retry could write to the lead twice */
export const UNSURE_MARK = '[неизвестно, ушло ли]';

/**
 * Whether a failed send may still have reached the server (23.12, the drill «the mail service took the letter, the
 * answer was lost»): the connection timed out or broke while the text was being handed over, not while connecting,
 * greeting or logging in. Those letters are not retried blindly: the owner looks in the mailbox's Sent folder first.
 */
export function sentUnknown(e: unknown): boolean {
  const err = e as { code?: unknown; command?: unknown; message?: unknown } | null;
  const message = typeof err?.message === 'string' ? err.message : String(e);
  const code = typeof err?.code === 'string' ? err.code : '';
  const command = typeof err?.command === 'string' ? err.command.toUpperCase() : '';
  const broke = /^(?:ETIMEDOUT|ECONNRESET|EPIPE|ESOCKET)$/.test(code) || /time ?out|timed out|connection closed|socket hang up|unexpected close/i.test(message);
  if (!broke) return false;
  if (command) return command.startsWith('DATA') || command === 'BDAT';
  return !/\bconnect(?:ion timeout|ion refused)?\b|greeting|ENOTFOUND|ECONNREFUSED|\b535\b|auth|login/i.test(message);
}

/** Who let a letter go: the owner (release, «send now»), the writer's earned trust, or a code rule (the night's fresh figures). */
export type ApprovedBy = 'owner' | 'trust' | 'code';

interface MailboxRow {
  id: MailboxId;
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
  mailbox: string | null;
  approved_by?: string;
  approved_at?: string | null;
  approved?: string;
}

/** The issue line of a practice draft: held for review, not counted against the mailbox's day. */
export const PRACTICE_MARK = '[учебный] черновик тренировки: сам не уйдёт, только после проверки';

/** why a draft from a marked task waits (see TAINT_MARK in tools.ts) */
export const TAINTED_ISSUE = 'задача читала чужой текст (страницы, письма): посмотри перед отправкой';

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
    this.svc.ownerDesk.decide('autorun', 'fire', null, null, text);
  }

  /** «США», «США · ящик 2»: how the owner sees a mailbox in notes and toasts. */
  private label(id: MailboxId): string {
    const n = id.split('.')[1];
    return `${regionOf(id) === 'us' ? 'США' : 'Польша'}${n ? ` · ящик ${n}` : ''}`;
  }

  /** One mailbox. The region's first one is made on first use; extra ones exist only after addMailbox. */
  private row(id: MailboxId): MailboxRow {
    if (id === 'us' || id === 'pl') {
      const d = id === 'us' ? { preset: 'proton', ...PRESETS['proton']!, perDay: 5 } : { preset: 'outlook', ...PRESETS['outlook']!, perDay: 3 };
      this.db.prepare('INSERT OR IGNORE INTO agent_mailboxes (id, region, preset, host, port, secure, per_day) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, id, d.preset, d.host, d.port, d.secure ? 1 : 0, d.perDay);
    }
    const r = this.db.prepare('SELECT * FROM agent_mailboxes WHERE id = ?').get(id) as MailboxRow | undefined;
    if (!r) throw new DeskError('NOT_FOUND', 'такого ящика нет');
    return r;
  }

  /** The mailboxes of a region (or all), the first one of each region first. */
  private rows(region?: Region): MailboxRow[] {
    this.row('us');
    this.row('pl');
    const all = (this.db.prepare('SELECT * FROM agent_mailboxes').all() as MailboxRow[]).sort((a, b) => MAILBOX_IDS.indexOf(a.id) - MAILBOX_IDS.indexOf(b.id));
    return region ? all.filter((r) => r.region === region) : all;
  }

  private sentToday(id: MailboxId): number {
    const day = this.now().slice(0, 10);
    return (this.db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE mailbox = ? AND status = 'sent' AND substr(sent_at, 1, 10) = ?").get(id, day) as { n: number }).n;
  }

  private writer(id: MailboxId) {
    return this.svc.bySlug(writerSlug(id));
  }

  /** The last letters of this mailbox's writer the owner decided on: released or sent = approved, skipped = rejected. */
  reviewed(id: MailboxId): { approved: number; rejected: number } {
    // a letter the reviewer had to rewrite is neither the writer's success nor its failure: it does not count
    const rows = this.db.prepare("SELECT status FROM agent_outbox WHERE mailbox = ? AND status IN ('sent', 'ready', 'skipped') AND issues NOT LIKE '%[правка Глаза]%' AND error NOT LIKE '%[правка Глаза]%' ORDER BY id DESC LIMIT ?").all(id, TRUST_WINDOW) as { status: string }[];
    const rejected = rows.filter((r) => r.status === 'skipped').length;
    return { approved: rows.length - rejected, rejected };
  }

  /** May this mailbox's writer send without the owner's look? Each writer earns that trust by itself. */
  trusted(id: MailboxId): boolean {
    const agent = this.writer(id);
    return agent ? mayGoUnseen(levelOf(agent).layer.index, this.reviewed(id)) : false;
  }

  /** The writer of this mailbox: its layer is a ceiling over the owner's own cap. */
  private writerLayerCap(id: MailboxId): number {
    const agent = this.writer(id);
    return agent ? levelOf(agent).layer.letters : 2;
  }

  private writerId(id: MailboxId): number | null {
    return this.writer(id)?.id ?? null;
  }

  /** One mailbox's day: its own warm-up and its own bounces (each mailbox is a separate platform with its own reputation). */
  private capToday(id: MailboxId, perDay: number): number {
    const first = this.db.prepare("SELECT MIN(sent_at) AS t FROM agent_outbox WHERE mailbox = ? AND status = 'sent'").get(id) as { t: string | null };
    const now = this.ctx.clock.now().getTime();
    const days = first.t ? Math.floor((now - new Date(first.t).getTime()) / 86_400_000) : 0;
    let base = warmupCap(days);
    // brake: bounces of OUR letters (sent by this mailbox) — more than 5% in a week, or any spam-filter bounce in two days, halves the day
    const since = (d: number): string => new Date(now - d * 86_400_000).toISOString();
    const sent7 = (this.db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE mailbox = ? AND status = 'sent' AND sent_at > ?").get(id, since(7)) as { n: number }).n;
    // a bounce from an address that was never the business's own (a font author's mail scraped from the site's CSS)
    // says nothing about how mailboxes treat us: the reviewer marks it misaddressed and the brake ignores it
    const ours = "ref_id IN (SELECT lead_id FROM agent_outbox WHERE mailbox = ? AND status = 'sent') AND params NOT LIKE '%\"misaddressed\":true%'";
    const bounced7 = (this.db.prepare(`SELECT COUNT(*) AS n FROM activity WHERE kind = 'lead.bounced' AND at > ? AND ${ours}`).get(since(7), id) as { n: number }).n;
    const spam2 = (this.db.prepare(`SELECT COUNT(*) AS n FROM activity WHERE kind = 'lead.bounced' AND at > ? AND params LIKE '%spam_filter%' AND ${ours}`).get(since(2), id) as { n: number }).n;
    if (spam2 > 0 || (sent7 >= 10 && bounced7 / sent7 > 0.05)) base = Math.max(2, Math.floor(base / 2));
    return Math.min(perDay, base);
  }

  /** Today's day of one mailbox: its warm-up and the owner's cap, under the ceiling of its own writer's layer. */
  private dayOf(r: MailboxRow): number {
    return Math.min(this.capToday(r.id, r.per_day), this.writerLayerCap(r.id));
  }

  /**
   * Takes off the queue the letters that can never go: their lead asked not to be written to, the address bounced or does
   * not exist, or the lead is already past «new». Before, such a letter was dropped only at the moment of sending and
   * until then it counted as waiting, so the writer saw a full mailbox and wrote nothing (the day ended with 4 of 6).
   */
  private sweepDead(mailbox: string): void {
    const dead = this.db
      .prepare(
        `SELECT o.id, o.region, l.do_not_contact AS dnc, l.email_state AS es, l.status AS st, l.last_contact_on AS lc, l.notes FROM agent_outbox o JOIN leads l ON l.id = o.lead_id
         WHERE o.mailbox = ? AND o.status IN ('ready', 'held')`,
      )
      .all(mailbox) as { id: number; region: string; dnc: number; es: string | null; st: string; lc: string | null; notes: string }[];
    for (const d of dead) {
      const abroad = foreignCountry(d.region, d.notes ?? '');
      const gone = d.dnc === 1 || d.es === 'bad' || d.es === 'blocked' || !canWriteFirst({ status: d.st, lastContactOn: d.lc });
      if (!abroad && !gone) continue;
      const why = abroad ? `бизнес не в стране ящика (страна сайта ${abroad})` : d.dnc ? 'лид просил не писать' : d.es === 'bad' ? 'адрес не существует' : d.es === 'blocked' ? 'адрес уже отбивал письмо' : d.lc ? `лиду уже писали ${d.lc}` : `лид уже ${d.st}`;
      this.db.prepare("UPDATE agent_outbox SET status = 'skipped', error = ? WHERE id = ?").run(why, d.id);
      this.closeTask(d.id);
    }
  }

  /** The mailbox's own room today, without looking at the others: its day, minus what it sent and what waits. */
  private ownRoom(r: MailboxRow): { room: number; cap: number; open: number } {
    this.sweepDead(r.id);
    // a held draft nobody has decided on for a day stops taking a place: once seventeen of them filled the whole day
    // of studio@, its writer answered «mailbox full» 36 times running and 4–5 letters a day went instead of 20
    const stale = new Date(this.ctx.clock.now().getTime() - HELD_KEEPS_PLACE_MS).toISOString();
    const open = (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM agent_outbox WHERE mailbox = ? AND (status = 'ready' OR (status = 'held' AND created_at >= ?)) AND issues NOT LIKE '%${PRACTICE_MARK}%'`)
        .get(r.id, stale) as { n: number }
    ).n;
    const cap = this.dayOf(r);
    return { room: Math.max(0, cap - this.sentToday(r.id) - open), cap, open };
  }

  /**
   * How many new drafts this mailbox's writer may prepare now: its mailbox's day, minus the letters sent today and the ones
   * waiting (ready or held). The writers of a country work at the same time, each for its own mailbox; a lead is
   * reserved by the writer that takes it (holdLead), so two of them never write to the same business. A mailbox that is off
   * or unchecked takes nothing, so its writer rests instead of writing letters nobody can send.
   */
  draftRoom(id: MailboxId): { room: number; cap: number; open: number; reason: string } {
    const r = this.db.prepare('SELECT * FROM agent_mailboxes WHERE id = ?').get(id) as MailboxRow | undefined;
    if (!r && id !== regionOf(id)) return { room: 0, cap: 0, open: 0, reason: 'этого ящика больше нет' };
    const row = r ?? this.row(id);
    const own = this.ownRoom(row);
    if (!row.enabled || !row.verified_at) return { room: 0, cap: 0, open: own.open, reason: 'ящик не подключён или не проверен' };
    // checked and on, but its password cannot be read on this computer: nothing can go out, so nothing is written
    if (!passwordReadable(this.ctx, row.id)) return { room: 0, cap: 0, open: own.open, reason: NO_PASSWORD_HERE };
    return { ...own, reason: own.room ? '' : `ящик на сегодня занят: отправлено ${this.sentToday(row.id)}, ждут ${own.open}, день ${own.cap}` };
  }

  /**
   * Why this lead gets no new draft: its letter was already sent, or the owner/the Eye skipped it (wrong fact, wrong lead,
   * bad address). `ingest` drops a draft for such a lead anyway, so writing one only burns an engine (7 of 24 US
   * drafts in a week went to leads whose letter had been skipped, and vanished without a word). Null = the lead is open.
   */
  decidedFor(leadId: number): string | null {
    // a practice draft taken off after its review says nothing about the lead (four good leads were shut out so)
    const row = this.db.prepare("SELECT id, status FROM agent_outbox WHERE lead_id = ? AND (status = 'sent' OR (status = 'skipped' AND issues NOT LIKE ?)) ORDER BY id DESC LIMIT 1").get(leadId, `%${PRACTICE_MARK}%`) as { id: number; status: string } | undefined;
    if (!row) return null;
    return row.status === 'sent' ? `письмо #${row.id} ему уже ушло` : `письмо #${row.id} ему снято при проверке`;
  }

  /**
   * Reserves a lead for this mailbox's writer. False when another writer holds it (for the next few hours) or another
   * mailbox already has a letter for it waiting; the writer then takes the next lead.
   */
  holdLead(leadId: number, box: MailboxId): boolean {
    const now = this.ctx.clock.now();
    const held = this.db.prepare('SELECT mailbox, until FROM agent_lead_holds WHERE lead_id = ?').get(leadId) as { mailbox: string; until: string } | undefined;
    if (held && held.mailbox !== box && held.until > now.toISOString()) return false;
    const waiting = this.db.prepare("SELECT mailbox FROM agent_outbox WHERE lead_id = ? AND status IN ('ready', 'held')").get(leadId) as { mailbox: string | null } | undefined;
    if (waiting && waiting.mailbox && waiting.mailbox !== box) return false;
    this.db
      .prepare('INSERT INTO agent_lead_holds (lead_id, mailbox, until) VALUES (?, ?, ?) ON CONFLICT(lead_id) DO UPDATE SET mailbox = excluded.mailbox, until = excluded.until')
      .run(leadId, box, new Date(now.getTime() + HOLD_MS).toISOString());
    return true;
  }

  /**
   * The writer of an extra mailbox gets its task by itself (only with autorun on): the day's circle starts the first writer
   * of each country, and the others start on the next free leads whenever their mailbox has room. After a run that met
   * leads the next one comes in forty minutes (three letters a run, half of them declined: at one run in three hours a day
   * of 25 ended with five); after one that met none, in three hours.
   */
  nudge(): number {
    if (this.svc.meta('autorun') !== '1') return 0;
    const now = this.ctx.clock.now();
    let made = 0;
    for (const r of this.rows()) {
      if (this.draftRoom(r.id).room === 0) continue;
      const agent = this.writer(r.id);
      if (!agent) continue;
      // the first writer of a region starts with the day's circle; after it has run, a place that frees up during the day
      // (a letter dropped, a draft rejected) is refilled the same way as for the extra mailboxes (the day ended 4 of 6)
      if (r.id === r.region) {
        const today = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
        if (!this.db.prepare('SELECT 1 FROM agent_tasks WHERE agent_id = ? AND created_at >= ? LIMIT 1').get(agent.id, today)) continue;
      }
      const busy = this.db.prepare("SELECT 1 FROM agent_tasks WHERE agent_id = ? AND status IN ('queued', 'running') LIMIT 1").get(agent.id);
      const last = Number(this.svc.meta(`nudge.${r.id}`) || 0);
      if (busy || now.getTime() - last < (this.foundLeads(agent.id) ? NUDGE_AFTER_WORK_MS : NUDGE_AFTER_NOTHING_MS)) continue;
      if (this.restsWithoutLeads(agent.id, now)) continue;
      this.svc.setMeta(`nudge.${r.id}`, String(now.getTime()));
      this.svc.createTask(agent.id, `Письма следующим лидам (${this.label(r.id)})`, `Очередь дошла до ящика «${this.label(r.id)}»: письма следующим свободным лидам, только для этого ящика. Ничего не отправлять.`, { duty: true });
      made += 1;
    }
    return made;
  }

  /** The writer's last run met leads (it wrote, or read their sites and declined): there is more where they came from. */
  private foundLeads(agentId: number): boolean {
    const last = this.db.prepare('SELECT status, result FROM agent_tasks WHERE agent_id = ? ORDER BY id DESC LIMIT 1').get(agentId) as { status: string; result: string } | undefined;
    return !!last && (last.status === 'done' || last.status === 'waiting') && /^## Лид #|^Пропущены: #/m.test(last.result);
  }

  /**
   * The writer's last run found no lead it could write to, and no new lead has come since: it is not woken again for half a
   * day. Before, it was asked every three hours, each empty run waited for the owner's «да» and the board of США 2 filled
   * with twelve identical «Письма следующим лидам» that all said «в очереди нет подходящих лидов». A run that wrote letters
   * changes nothing here: the mailbox's room still decides (its drafts are in the outbox already, the «да» is for the board).
   */
  private restsWithoutLeads(agentId: number, now: Date): boolean {
    const last = this.db
      .prepare("SELECT result, updated_at FROM agent_tasks WHERE agent_id = ? AND status IN ('done', 'waiting') ORDER BY id DESC LIMIT 1")
      .get(agentId) as { result: string; updated_at: string } | undefined;
    if (!last || !NO_LEADS.test(last.result)) return false;
    if (now.getTime() - Date.parse(last.updated_at) >= EMPTY_REST_MS) return false;
    return !this.db.prepare('SELECT 1 FROM leads WHERE created_at > ? LIMIT 1').get(last.updated_at);
  }

  /**
   * Writers that should be writing and are not: the mailbox has room, leads wait in the queue, and no run of the writer
   * has ended in twelve hours. It looks at the outcome and not at a cause, because the cause is what nobody thought of
   * (16.12: one remark blocked every new task, the office looked healthy and no letter was written all day).
   */
  watchWriters(): void {
    if (this.svc.meta('autorun') !== '1') return;
    const now = this.ctx.clock.now();
    for (const r of this.rows()) {
      const job = `writer.${r.id}`;
      const label = `автор писем · ${this.label(r.id)}`;
      const agent = this.writer(r.id);
      const bad = this.ctx.health.broken().some((b) => b.job === job);
      if (!agent || this.draftRoom(r.id).room === 0 || this.restsWithoutLeads(agent.id, now)) {
        if (bad) this.ctx.health.retire(job, 'писать сейчас некуда или некому: автор отдыхает по делу');
        continue;
      }
      const last = (this.db.prepare("SELECT MAX(updated_at) AS at FROM agent_tasks WHERE agent_id = ? AND status IN ('done', 'waiting')").get(agent.id) as { at: string | null }).at;
      if (last === null) continue; // hired just now
      const hours = Math.floor((now.getTime() - Date.parse(last)) / 3_600_000);
      if (hours * 3_600_000 < WRITER_STANDS_MS) {
        if (bad) this.ctx.health.ok(job, label);
        continue;
      }
      const queued = (this.db.prepare("SELECT COUNT(*) AS n FROM leads WHERE status = 'queued' AND channel = 'email' AND language = ?").get(r.region === 'us' ? 'en' : 'pl') as { n: number }).n;
      if (queued === 0) continue;
      this.ctx.health.fail(job, label, {
        error: `${hours} ч ни одного письма, хотя ящик свободен и в очереди ${queued} лидов`,
        hint: 'открой автора в Офисе: последняя задача и её журнал покажут, на чём он встал',
      });
    }
  }

  mailboxes(): MailboxInfo[] {
    const checks = placementsOf(this.db);
    const standing = standingLetters(this.db);
    return this.rows().map((r) => ({
      id: r.id,
      region: r.region,
      main: r.id === r.region,
      preset: r.preset,
      host: r.host,
      port: r.port,
      secure: r.secure === 1,
      user: r.user,
      fromName: r.from_name,
      fromEmail: r.from_email,
      perDay: r.per_day,
      capToday: this.capToday(r.id, r.per_day),
      sentToday: this.sentToday(r.id),
      enabled: r.enabled === 1,
      auto: r.auto === 1,
      verifiedAt: r.verified_at,
      lastError: r.last_error,
      // the list is asked on every refresh of the screen: a password this computer cannot read is not decrypted each time
      hasPassword: passwordReadable(this.ctx, r.id),
      window: windowNow(r.region, this.ctx.clock.now(), this.ctx.settings.get().reverse.mechanics.holidays),
      placement: checks.find((p) => p.box === r.id) ?? null,
      standing: standing.get(r.id) ?? 0,
    }));
  }

  /** One more mailbox for the region (up to four): off and empty until the owner fills it and checks the connection. */
  addMailbox(region: Region): MailboxInfo[] {
    const used = new Set(this.rows(region).map((r) => r.id));
    const free = MAILBOX_IDS.find((id) => regionOf(id) === region && !used.has(id));
    if (!free) throw new DeskError('LIMIT', 'у региона уже 4 ящика');
    this.db.prepare("INSERT INTO agent_mailboxes (id, region, preset, host, port, secure, per_day) VALUES (?, ?, 'custom', '', 587, 0, 5)").run(free, region);
    // every mailbox has its own writer, with its own level and training
    this.svc.ensureWriter(writerSlug(free));
    this.note(`добавлен ящик: ${this.label(free)}, у него свой автор писем`);
    return this.mailboxes();
  }

  /** Removes an extra mailbox with its password. Its sent letters stay in the history; a new mailbox in the same slot starts its warm-up from zero. */
  removeMailbox(id: MailboxId): MailboxInfo[] {
    if (id === regionOf(id)) throw new DeskError('CONFLICT', 'первый ящик региона не удаляется: его можно выключить');
    this.row(id);
    this.ctx.secrets.clear(passKey(id));
    forgetPassword(this.ctx, id);
    // letters still waiting go to the region's first mailbox (they were written to the same rules); the sent ones keep the trace
    this.db.prepare("UPDATE agent_outbox SET mailbox = ? WHERE mailbox = ? AND status IN ('ready', 'held', 'failed')").run(regionOf(id), id);
    this.db.prepare('UPDATE agent_outbox SET mailbox = ? WHERE mailbox = ?').run(`${id}~${this.now().slice(0, 10)}`, id);
    this.db.prepare('DELETE FROM agent_mailboxes WHERE id = ?').run(id);
    this.svc.dropWriter(writerSlug(id));
    this.note(`удалён ящик: ${this.label(id)}`);
    return this.mailboxes();
  }

  saveMailbox(input: MailboxSave): MailboxInfo[] {
    const id = input.id ?? input.region;
    if (!id) throw new DeskError('VALIDATION', 'какой ящик сохранить?');
    const before = this.row(id);
    this.db
      .prepare('UPDATE agent_mailboxes SET preset = ?, host = ?, port = ?, secure = ?, user = ?, from_name = ?, from_email = ?, per_day = ?, enabled = ? WHERE id = ?')
      .run(input.preset ?? 'custom', input.host.trim(), input.port, input.secure ? 1 : 0, input.user.trim(), input.fromName.trim() || 'Lulu', input.fromEmail.trim(), input.perDay, input.enabled ? 1 : 0, id);
    if (input.password) {
      this.ctx.secrets.set(passKey(id), input.password);
      forgetPassword(this.ctx, id);
    }
    // other access data or a new password: the connection must be checked again, and the autosender stops until it is
    if (input.password || before.host !== input.host.trim() || before.port !== input.port || before.user !== input.user.trim() || before.secure !== (input.secure ? 1 : 0)) {
      this.db.prepare("UPDATE agent_mailboxes SET verified_at = NULL, auto = 0, fails = 0, last_error = '' WHERE id = ?").run(id);
    }
    if (!input.enabled) this.db.prepare('UPDATE agent_mailboxes SET auto = 0 WHERE id = ?').run(id);
    return this.mailboxes();
  }

  clearPassword(id: MailboxId): MailboxInfo[] {
    this.row(id);
    this.ctx.secrets.clear(passKey(id));
    forgetPassword(this.ctx, id);
    this.db.prepare('UPDATE agent_mailboxes SET verified_at = NULL, auto = 0 WHERE id = ?').run(id);
    return this.mailboxes();
  }

  /** The autosender may be switched on only for a mailbox whose connection was checked. */
  setAuto(id: MailboxId, on: boolean): MailboxInfo[] {
    const r = this.row(id);
    if (on && (!r.enabled || !r.verified_at)) throw new DeskError('CONFLICT', 'сначала включи ящик и проверь соединение');
    this.db.prepare('UPDATE agent_mailboxes SET auto = ?, fails = 0 WHERE id = ?').run(on ? 1 : 0, id);
    this.note(`автоотправка (${this.label(id)}) ${on ? 'включена' : 'выключена'}`);
    return this.mailboxes();
  }

  /** Login for reading replies (IMAP) of an enabled, checked mailbox; null when it cannot be read. */
  imapAccess(id: MailboxId): { host: string; port: number; secure: boolean; user: string; pass: string } | null {
    const row = this.db.prepare('SELECT * FROM agent_mailboxes WHERE id = ?').get(id) as MailboxRow | undefined;
    if (!row) return null;
    // the reply reader asks every round: an unreadable password is not tried again each time (each try logs a warning)
    const pass = passwordReadable(this.ctx, id) ? this.ctx.secrets.get(passKey(id)) : null;
    const imap = imapOf(row.preset);
    if (!row.verified_at || !row.user || !pass || !imap) return null;
    return { ...imap, user: row.user, pass };
  }

  /** Every mailbox whose replies can be read, for the inbox reader. */
  readable(): { id: MailboxId; region: Region; label: string }[] {
    return this.rows()
      .filter((r) => this.imapAccess(r.id) !== null)
      .map((r) => ({ id: r.id, region: r.region, label: this.label(r.id) }));
  }

  private mailer(id: MailboxId): { mailer: Mailer; row: MailboxRow } {
    const row = this.row(id);
    const pass = this.ctx.secrets.get(passKey(id));
    if (!row.host || !row.user || !row.from_email) throw new DeskError('VALIDATION', 'заполни хост, логин и адрес отправителя');
    if (!pass) throw new DeskError('VALIDATION', 'пароль ящика не введён');
    return { mailer: mailerFor({ host: row.host, port: row.port, secure: row.secure === 1, user: row.user, pass }), row };
  }

  /** Opens the connection and logs in; sends nothing. */
  async verify(id: MailboxId): Promise<MailboxInfo[]> {
    try {
      await this.mailer(id).mailer.verify();
      this.db.prepare("UPDATE agent_mailboxes SET verified_at = ?, last_error = '', fails = 0 WHERE id = ?").run(this.now(), id);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.db.prepare('UPDATE agent_mailboxes SET verified_at = NULL, auto = 0, last_error = ? WHERE id = ?').run(truncate(message, 300), id);
      if (e instanceof DeskError) throw e;
    }
    return this.mailboxes();
  }

  /** A test letter to an address the owner names (usually his own). Not counted anywhere. */
  async testSend(id: MailboxId, to: string, copyOf?: number): Promise<{ ok: true }> {
    if (!EMAIL.test(to)) throw new DeskError('VALIDATION', 'нужен адрес получателя');
    const { mailer, row } = this.mailer(id);
    if (copyOf !== undefined) {
      // the same letter a lead got (subject, body, headers), so the test lands where real letters land;
      // it goes to the owner's address only and changes nothing in the queue or the day's count
      const item = this.db.prepare('SELECT subject, body, region FROM agent_outbox WHERE id = ?').get(copyOf) as { subject: string; body: string; region: string } | undefined;
      if (!item) throw new DeskError('NOT_FOUND', `письма #${copyOf} нет`);
      await mailer.sendMail({
        from: `${row.from_name} <${row.from_email}>`,
        to,
        subject: item.subject,
        text: item.body,
        headers: item.region === 'us' ? { 'List-Unsubscribe': `<mailto:${row.from_email}?subject=unsubscribe>` } : {},
      });
      return { ok: true };
    }
    await mailer.sendMail({ from: `${row.from_name} <${row.from_email}>`, to, subject: 'REVERSE: проверка ящика', text: `Это тестовое письмо из REVERSE. Ящик «${this.label(id)}» работает.\n\n${row.from_name}` });
    return { ok: true };
  }

  /** A copy of the mailbox's last real letter to the owner's own address, kept as a check he marks after a look into the folder. */
  async placementTest(id: MailboxId, to: string): Promise<MailboxInfo[]> {
    const letter = this.db
      .prepare("SELECT id FROM agent_outbox WHERE COALESCE(mailbox, region) = ? AND status IN ('sent', 'ready') ORDER BY status = 'sent' DESC, sent_at DESC, id DESC LIMIT 1")
      .get(id) as { id: number } | undefined;
    if (!letter) throw new DeskError('NOT_FOUND', 'у этого ящика ещё нет ни одного письма: копировать нечего');
    await this.testSend(id, to, letter.id);
    this.svc.setMeta(PLACEMENTS, withPlacement(placementsOf(this.db), { at: this.now(), box: id, service: to.split('@')[1]!.trim().toLowerCase(), letter: letter.id, where: null }));
    return this.mailboxes();
  }

  /** Where the owner found the copy. */
  placementMark(id: MailboxId, at: string, where: Place): MailboxInfo[] {
    const next = markedPlacement(placementsOf(this.db), id, at, where);
    if (!next) throw new DeskError('NOT_FOUND', 'такой проверки нет');
    this.svc.setMeta(PLACEMENTS, next);
    return this.mailboxes();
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
      mailbox: r.mailbox,
    }));
  }

  /**
   * The finished drafts of a letter writer's task go into the queue of ITS mailbox (e-mail only; the rest stay as text for
   * hand work): a letter written by the second mailbox's writer goes only from the second mailbox.
   */
  /** The bodies of the region's last letters (sent, waiting or held): the writers vary their words against these. */
  recentBodies(region: string, n = 20): string[] {
    return (this.db.prepare("SELECT body FROM agent_outbox WHERE region = ? AND status IN ('sent', 'ready', 'held') ORDER BY id DESC LIMIT ?").all(region, n) as { body: string }[]).map((r) => r.body);
  }

  ingest(taskId: number, box: MailboxId, text: string, brandHit: (t: string) => boolean, opts: { tainted?: boolean } = {}): number {
    const region = regionOf(box);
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
      // the models keep writing «… themselves — $129»; a long dash reads as machine-made in an English e-mail
      // no link in a US letter (it took the letter to Gmail's Spam); the Polish letters keep theirs for now
      if (region === 'us') {
        d.body = withUsFooter(withoutLinks(usDashes(d.body)));
        // a fault with a picture: the letter offers the picture instead of the price (picture-ask.ts)
        const made = picturesOffered(this.ctx) ? withPicture(d, domainOf(lead.url), lead.id, this.recentBodies('us')) : null;
        if (made && showsWhatItSays(leads.site.photos.of(lead.id), made)) Object.assign(d, { subject: made.subject, body: made.body });
      } else d.body = withPortfolio(d.body, 'pl');
      d.subject = tidySubject(d.subject);
      // «blocked» = this address already bounced a letter for a reason other than «no such user»: writing again hurts the mailbox
      if (lead.channel !== 'email' || lead.doNotContact || lead.emailState === 'bad' || lead.emailState === 'blocked') continue;
      if ((region === 'pl') !== (lead.language === 'pl')) continue;
      // a Russian-speaking lead is never a US mailbox's: it is written to by hand
      if (region === 'us' && lead.language !== 'en') continue;
      // the US mailboxes write to the USA only: an English lead of another country is never theirs
      if (region === 'us' && countryOfCity(lead.city) === 'GB') continue;
      const to = EMAIL.exec(lead.contact)?.[0];
      if (!to) continue;
      if (region !== 'us') d.body = withTag(d.body, lead.id);
      const issues = lintDraft({ heading: block.heading, body: `**Канал:** email\n**Тема:** ${d.subject}\n**Текст:**\n${d.body}` }, region, this.ctx.settings.get().outreach.fixPrices);
      if (brandHit(`${d.subject}\n${d.body}`)) issues.push('в письме слова из мира бренда');
      // an office line in Russian inside an English letter («Пропущены: #538 — движок вернул пустой ответ» in #91)
      if (region === 'us' && /[А-Яа-яЁё]/.test(`${d.subject}\n${d.body}`)) issues.push('в английском письме русский текст (служебная строка офиса?) — убери перед отправкой');
      // the domain says OK to any made-up address (catch-all). On the business's own domain that is no doubt about the
      // address: its server takes whatever comes to it. 22 such letters to 23.12: 18 released over this flag, 3 sent and
      // none bounced, and none taken out for the address (the morning summary: «ошибается чаще, чем права»). Only an
      // address on a domain other than the site's waits for the owner's look.
      if (isAcceptAll(lead.emailState, lead.emailDetail) && !(lead.url && ownMail(to, lead.url))) issues.push('сервер принимает любой адрес (catch-all): проверка ящика ничего не значит, глянь адрес на сайте');
      // an address that is probably dead (a stale consumer box on an old site, a box on a near-twin domain) waits for a look
      const doubt = lead.emailState === 'ok' ? null : doubtfulMail(to, lead.url, copyrightYears(lead.notes), new Date().getFullYear());
      if (doubt) issues.push(doubt);
      // a near copy of a recent letter: spam filters group such letters, so it waits for a rewrite (0.89–1.0 alike)
      // the shape of the letters that went out: one far shorter or far longer waits for the owner's look
      const shape = lengthIssue(d.body, (this.db.prepare("SELECT body FROM agent_outbox WHERE region = ? AND status = 'sent' ORDER BY id DESC LIMIT 12").all(region) as { body: string }[]).map((r) => r.body));
      if (shape) issues.push(shape);
      const twin = (this.db.prepare("SELECT id, body FROM agent_outbox WHERE region = ? AND lead_id != ? AND status IN ('sent', 'ready', 'held') ORDER BY id DESC LIMIT 30").all(region, lead.id) as { id: number; body: string }[])
        .map((r) => ({ id: r.id, k: likeness(d.body, r.body) }))
        .sort((a, b) => b.k - a.k)[0];
      if (twin && twin.k >= LIKENESS_LIMIT) issues.push(`почти копия письма #${twin.id} (${Math.round(twin.k * 100)} % совпадает): перепиши своими словами`);
      const detail = (this.db.prepare('SELECT screen_detail FROM leads WHERE id = ?').get(lead.id) as { screen_detail: string } | undefined)?.screen_detail ?? '';
      issues.push(...reviewFlags(detail, lead.notes), ...factFlags(detail, `${d.subject}\n${d.body}`));
      const unread = region === 'us' && leads.site.hasOwnSite(lead) ? unreadFacts(d.body) : [];
      if (unread.length) issues.push(`НЕ ДОКАЗАНО: такой факт о сайте проверить нечем${quoteOf(unread[0]!)}`);
      // words in quotes are read by the owner as words of his page: only those the check wrote down may stand there
      const strange = region === 'us' ? quotesIn(d.body).find((q) => !`${lead.notes} ${lead.name}`.toLowerCase().includes(q.toLowerCase())) : undefined;
      if (strange) issues.push(`НЕ ДОКАЗАНО: письмо цитирует «${strange.slice(0, 60)}», а проверка таких слов на сайте не записала`);
      if (region === 'us' && /\b(?:the|our|site|website) check\b|\bour (?:scan|audit)\b/i.test(d.body)) issues.push('письмо рассказывает о «проверке»: человек просто открыл сайт');
      // a lead the queue would no longer offer (not their site, a chain's branch, only «no booking» on a dead site)
      if (region === 'us') {
        const notWorth = notWorthWhy(lead.url, detail, `${lead.name} ${lead.city}`);
        if (notWorth) issues.push(`не стоит письма: ${notWorth}`);
      }
      const existing = this.db.prepare('SELECT id, status, issues FROM agent_outbox WHERE lead_id = ? ORDER BY id DESC').get(lead.id) as { id: number; status: string; issues: string } | undefined;
      if (existing && (existing.status === 'sent' || (existing.status === 'skipped' && !existing.issues.includes(PRACTICE_MARK)))) continue;
      // a draft waits for the owner's eyes unless the writer has earned trust (⟡03 FLOW and the owner keeps approving)
      // a practice draft never goes out by itself, even from a trusted writer: the reviewer releases it or rejects it
      if (practice) issues.unshift(PRACTICE_MARK);
      // the task that wrote it read text nobody vouched for (a page, a letter): never leaves unseen
      if (opts.tainted) issues.push(TAINTED_ISSUE);
      const status = !issues.length && this.trusted(box) ? 'ready' : 'held';
      let rowId = existing?.id ?? 0;
      if (existing) {
        this.db.prepare('UPDATE agent_outbox SET region = ?, mailbox = ?, task_id = ?, to_addr = ?, subject = ?, body = ?, status = ?, issues = ?, error = ?, created_at = ? WHERE id = ?').run(region, box, taskId, to, d.subject, d.body, status, issues.join('\n'), '', this.now(), existing.id);
      } else {
        rowId = Number(this.db.prepare('INSERT INTO agent_outbox (region, mailbox, lead_id, task_id, to_addr, subject, body, status, issues, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(region, box, lead.id, taskId, to, d.subject, d.body, status, issues.join('\n'), this.now()).lastInsertRowid);
      }
      // a clean letter of a trusted writer is let go by that trust; a held one is let go by nobody yet
      if (status === 'ready') this.approve(rowId, 'trust');
      else this.unapprove(rowId);
      this.written(lead.id);
      added += 1;
    }
    if (added > 0) this.svc.appendLog(taskId, `в очередь отправки добавлено писем: ${added}`, 'result');
    if (!practice) {
      const out = this.settleDeclines(taskId, text);
      if (out.length) this.svc.appendLog(taskId, `без письма по решению автора, из очереди убраны: ${out.map((id) => `#${id}`).join(', ')} (причина записана в заметки лида)`, 'result');
    }
    return added;
  }

  /**
   * A lead the writer declined leaves the queue with the writer's reason in its notes, as the code's own checks do
   * («убран из очереди»). Only a lead still «queued» with no letter of its own sent or waiting; a lead whose notes already
   * carry this task's line is left alone (the owner may have put it back). Returns the lead ids taken out.
   */
  settleDeclines(taskId: number, text: string): number[] {
    const leads = leadsService(this.ctx);
    const day = this.now().slice(0, 10).split('-').reverse().slice(0, 2).join('.');
    const out: number[] = [];
    for (const d of declinesOf(text)) {
      let lead;
      try {
        lead = leads.get(d.leadId);
      } catch {
        continue;
      }
      if (lead.status !== 'queued' || lead.notes.includes(`задача #${taskId}]`)) continue;
      const letter = this.db.prepare("SELECT 1 FROM agent_outbox WHERE lead_id = ? AND status IN ('sent', 'ready', 'held')").get(lead.id);
      if (letter) continue;
      const line = `[автор писем ${day}, задача #${taskId}] письма нет: ${d.reason || 'автор не стал писать'}`;
      leads.update(lead.id, { status: 'new', notes: lead.notes ? `${lead.notes}\n${line}` : line });
      out.push(lead.id);
    }
    return out;
  }

  /**
   * The same for the writers' answers of the last three weeks: the declines written before this was kept. Cheap
   * (text only), at most once an hour from the autosender's minute.
   */
  settleOldDeclines(now: Date, days = 21): number {
    const since = new Date(now.getTime() - days * 86_400_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT t.id, t.result, t.title FROM agent_tasks t JOIN agents a ON a.id = t.agent_id
         WHERE a.slug IN (${WRITER_SLUGS.map((s) => `'${s}'`).join(', ')}) AND t.status IN ('waiting', 'done') AND t.updated_at >= ? AND t.result LIKE '%Лид #%'
         ORDER BY t.id`,
      )
      .all(since) as { id: number; result: string; title: string }[];
    let n = 0;
    for (const r of rows) if (!/учебн|тренировк/i.test(r.title)) n += this.settleDeclines(r.id, r.result).length;
    return n;
  }

  skip(id: number): OutboxItem[] {
    this.db.prepare("UPDATE agent_outbox SET status = 'skipped' WHERE id = ? AND status IN ('ready', 'held', 'failed')").run(id);
    this.closeTask(id);
    return this.items();
  }

  /**
   * Sends a draft back to its writer: the draft goes, the lead stays open and is written to again in the next run. «Не
   * отправлять» says no to the LEAD (one business, one letter), so a weak letter to a good lead had no way back: it went
   * out as it was or the lead was lost. The remark goes with the lead's data and into the writer's lessons.
   */
  rewrite(id: number, remark = ''): OutboxItem[] {
    const row = this.db.prepare("SELECT lead_id, region, mailbox, subject FROM agent_outbox WHERE id = ? AND status IN ('ready', 'held', 'failed')").get(id) as { lead_id: number; region: Region; mailbox: string | null; subject: string } | undefined;
    if (!row) throw new DeskError('CONFLICT', 'это письмо уже ушло или снято');
    const leads = leadsService(this.ctx);
    const lead = leads.get(row.lead_id);
    const note = remark.trim().slice(0, 500);
    this.closeTask(id, true);
    this.db.transaction(() => {
      this.svc.setMeta(REWRITES, JSON.stringify({ ...Object.fromEntries(this.rewrites()), [lead.id]: note || 'напиши заново, строго по стилю' }));
      this.db.prepare('DELETE FROM agent_outbox WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM agent_lead_holds WHERE lead_id = ?').run(lead.id);
      if (lead.status !== 'queued' && canWriteFirst(lead)) leads.update(lead.id, { status: 'queued' });
    })();
    const writer = this.writer((row.mailbox ?? row.region) as MailboxId);
    if (writer && note) this.svc.addFeedback(writer.id, undefined, 'bad', note);
    this.note(`${lead.name}: черновик «${row.subject}» вернулся автору${note ? `: ${note}` : ''}`);
    return this.items();
  }

  /** What the owner of the site will see where this letter points (leads/site-photo.ts). */
  photo(id: number): { image: string; caption: string; at: string } | null {
    const row = this.db.prepare('SELECT lead_id FROM agent_outbox WHERE id = ?').get(id) as { lead_id: number } | undefined;
    return row ? leadsService(this.ctx).site.photos.of(row.lead_id) : null;
  }

  /** Leads whose draft was sent back and not yet written again, with the reviewer's remark. */
  rewrites(): Map<number, string> {
    try {
      return new Map(Object.entries(JSON.parse(this.svc.meta(REWRITES) || '{}') as Record<string, string>).map(([id, note]) => [Number(id), note]));
    } catch {
      return new Map();
    }
  }

  private written(leadId: number): void {
    const left = this.rewrites();
    if (left.delete(leadId)) this.svc.setMeta(REWRITES, JSON.stringify(Object.fromEntries(left)));
  }

  /**
   * Releases every held draft no check has a remark on (style, facts, the site, practice): the reviewer reads the list
   * and lets them go at once instead of one by one. Drafts with remarks stay held.
   */
  /**
   * The letter that went to `leadId` reached a dead box and the lead now has the site's other address: the same letter goes
   * back to «held» with the new address, so the owner decides (one letter per business still holds: the first reached nobody).
   */
  resendToNewAddress(leadId: number, deadAddress: string, why: string): number | null {
    // one row per lead (the base keeps one letter per business): the sent letter itself goes back to «held» with the new
    // address; its first sending stays in the outreach log
    const last = this.db.prepare("SELECT * FROM agent_outbox WHERE lead_id = ? AND status = 'sent'").get(leadId) as (OutboxRow & { overridden?: string }) | undefined;
    if (!last) return null;
    // one second try per business: a resend that reached a dead box too is the end of the e-mail road for it
    if ([last.error, last.issues, last.overridden ?? ''].some((t) => (t ?? '').includes(RESEND_MARK))) return null;
    const lead = leadsService(this.ctx).get(leadId);
    const to = extractEmail(lead.contact);
    if (!to || to === deadAddress.toLowerCase()) return null;
    const issue = `${RESEND_MARK} первое письмо (${(last.sent_at ?? '').slice(0, 10)}) не дошло: ${deadAddress} — ${why}. То же письмо на ${to} (адрес с сайта). Отпустить, если согласен`;
    this.db.prepare("UPDATE agent_outbox SET status = 'held', to_addr = ?, issues = ?, error = ?, sent_at = NULL WHERE id = ?").run(to, issue, `${RESEND_MARK} ${deadAddress}`, last.id);
    this.unapprove(last.id);
    this.note(`${lead.name}: ${deadAddress} мёртв (${why}), то же письмо ждёт на ${to}`);
    return last.id;
  }

  releaseClean(): OutboxItem[] {
    const ids = (this.db.prepare("SELECT id FROM agent_outbox WHERE status = 'held' AND issues = ''").all() as { id: number }[]).map((r) => r.id);
    for (const id of ids) {
      this.db.prepare("UPDATE agent_outbox SET status = 'ready' WHERE id = ? AND status = 'held'").run(id);
      this.approve(id, 'owner');
    }
    return this.items();
  }

  /**
   * Writes down who let the letter go and what exactly: its address, subject and text as they stand now. The dossier
   * shows what changed after that, and the send holds a letter the owner let go whose address moves (MOVED_MARK).
   */
  approve(id: number, by: ApprovedBy): void {
    const r = this.db.prepare('SELECT to_addr, subject, body FROM agent_outbox WHERE id = ?').get(id) as { to_addr: string; subject: string; body: string } | undefined;
    if (!r) return;
    this.db.prepare('UPDATE agent_outbox SET approved_by = ?, approved_at = ?, approved = ? WHERE id = ?').run(by, this.now(), JSON.stringify({ to: r.to_addr, subject: r.subject, body: r.body }), id);
  }

  private unapprove(id: number): void {
    this.db.prepare("UPDATE agent_outbox SET approved_by = '', approved_at = NULL, approved = '' WHERE id = ?").run(id);
  }

  /**
   * Releases a held draft for the autosender after the owner read it. The checks' remarks it was held with are kept in
   * `overridden`: a reviewer who lets a letter go over a remark says the check was wrong this time, and the
   * office counts that per check (check-audit.ts) — a check that is wrong more often than right is found by itself.
   */
  release(id: number): OutboxItem[] {
    const changed = this.db
      .prepare("UPDATE agent_outbox SET status = 'ready', overridden = CASE WHEN issues <> '' THEN issues ELSE overridden END, issues = '' WHERE id = ? AND status IN ('held', 'failed')")
      .run(id);
    if (changed.changes > 0) this.approve(id, 'owner');
    return this.items();
  }

  /**
   * A letters task waits for the owner only while it has a letter to decide on. One whose drafts were all sent, skipped
   * or deleted, or that wrote none at all («no leads today»), is finished: after two quiet hours it is closed, so the
   * «waiting» list shows only what really needs a «yes». A task that asked the owner a question waits for his answer:
   * closed under it, the answer reached nobody and the headquarters' goal it belonged to hung for good.
   */
  closeSettled(now: Date): number {
    const before = new Date(now.getTime() - 2 * 3_600_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT t.id FROM agent_tasks t JOIN agents a ON a.id = t.agent_id
         WHERE t.status = 'waiting' AND a.slug IN (${WRITER_SLUGS.map((s) => `'${s}'`).join(', ')}) AND t.updated_at < ?
           AND NOT EXISTS (SELECT 1 FROM agent_outbox o WHERE o.task_id = t.id AND o.status IN ('ready', 'held', 'failed'))
           AND NOT EXISTS (SELECT 1 FROM agent_proposals p WHERE p.task_id = t.id AND p.kind = 'question' AND p.status = 'proposed')`,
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

  private closeTask(outboxId: number, leaving = false): void {
    const t = this.db.prepare('SELECT task_id FROM agent_outbox WHERE id = ?').get(outboxId) as { task_id: number | null } | undefined;
    if (!t?.task_id) return;
    const open = (this.db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE task_id = ? AND status IN ('ready', 'held', 'failed')").get(t.task_id) as { n: number }).n;
    if (open > (leaving ? 1 : 0)) return;
    try {
      if (this.svc.task(t.task_id).status === 'waiting') this.svc.setTask(t.task_id, 'done');
    } catch {
      // the task is gone or already finished
    }
  }

  /**
   * Sends one queued letter, always from the mailbox its writer wrote it for (a letter never changes mailbox on the way).
   * `byHand` = the owner pressed the button, so the working-hours window and the pause do not apply.
   */
  async send(id: number, byHand = true): Promise<OutboxItem[]> {
    const item = this.db.prepare('SELECT * FROM agent_outbox WHERE id = ?').get(id) as OutboxRow | undefined;
    if (!item) throw new DeskError('NOT_FOUND', 'письма нет в очереди');
    if (item.status === 'sent') throw new DeskError('CONFLICT', 'письмо уже отправлено');
    const leads = leadsService(this.ctx);
    let lead = leads.get(item.lead_id);
    // «send now» is the owner's «yes» to this very letter, as it stands
    if (byHand) {
      this.approve(id, 'owner');
      item.approved_by = 'owner';
    }
    // a resend to the other address after a dead one: the first letter reached nobody, so «already written to» does not hold
    const resend = (item.error ?? '').startsWith(RESEND_MARK) && !lead.doNotContact && !['replied', 'call', 'won', 'lost'].includes(lead.status);
    if (lead.emailState === 'bad' || lead.emailState === 'blocked' || !(resend || canWriteFirst(lead))) {
      this.db.prepare("UPDATE agent_outbox SET status = 'skipped', error = ? WHERE id = ?").run(lead.doNotContact ? 'лид просил не писать' : lead.emailState === 'bad' ? 'адрес не существует' : lead.emailState === 'blocked' ? 'адрес уже отбивал письмо' : lead.lastContactOn ? `лиду уже писали ${lead.lastContactOn}` : `лид уже ${lead.status}`, id);
      this.closeTask(id);
      throw new DeskError('CONFLICT', 'этому лиду писать нельзя: письмо снято с очереди');
    }
    const abroad = foreignCountry(item.region, lead.notes);
    if (abroad) {
      this.db.prepare("UPDATE agent_outbox SET status = 'skipped', error = ? WHERE id = ?").run(`бизнес не в стране ящика (страна сайта ${abroad})`, id);
      this.closeTask(id);
      throw new DeskError('CONFLICT', `сайт лида показывает страну ${abroad}: письмо снято с очереди`);
    }
    const meter = leads.snapshot().meters.find((m) => m.channel === 'email');
    if (meter && meter.sent >= meter.limit) throw new DeskError('LIMIT', 'дневной лимит писем по e-mail исчерпан');
    // the address itself, right before the letter: checked if it never was, moved to the site's next live address
    // when it is dead or a webmaster's box (Harborlight, Velvetloom: two of nineteen letters went to dead boxes)
    const addr = await leads.addresses.confirmAddress(lead.id);
    if (!addr.ok) {
      this.db.prepare("UPDATE agent_outbox SET status = 'skipped', error = ? WHERE id = ?").run(`адрес: ${addr.reason}`, id);
      this.closeTask(id);
      throw new DeskError('CONFLICT', `не отправлено: ${addr.reason}`);
    }
    if (addr.address && addr.address !== item.to_addr.toLowerCase()) {
      const was = item.to_addr;
      this.db.prepare('UPDATE agent_outbox SET to_addr = ? WHERE id = ?').run(addr.address, id);
      item.to_addr = addr.address;
      lead = leads.get(lead.id);
      // the owner said «yes» to a letter to `was`: to another address it goes only after his «yes» again
      if (item.approved_by === 'owner') {
        const why = `${MOVED_MARK} после твоего «отпустить» адрес сменился: ${was} → ${addr.address} (${addr.switched ? 'старый ящик мёртв или чужой' : 'ящик проверен заново'}). Отпусти ещё раз, если согласен`;
        this.db.prepare("UPDATE agent_outbox SET status = 'held', issues = ? WHERE id = ?").run(why, id);
        this.unapprove(id);
        this.note(`письмо ${lead.name} ждёт твоего «отпустить» заново: адрес сменился ${was} → ${addr.address}`);
        throw new DeskError('CONFLICT', `не отправлено: адрес сменился (${was} → ${addr.address}), письмо ждёт твоего «отпустить»`);
      }
      this.note(`адрес ${lead.name} заменён перед отправкой: ${addr.switched ?? 'старый'} → ${addr.address}`);
    }
    // the last look: a letter waits days in the queue and a site changes in that time, so the site is read again
    // and every fact the letter states must still hold, or the letter is held with the reason. A letter the owner released
    // after such a hold goes as it is: he has read the reason and decided.
    if (!(item.error ?? '').startsWith(PRESEND_MARK)) {
      const verdict = await leads.site.recheckBeforeSend(lead.id, item.body, item.subject);
      if (!verdict.ok) {
        this.db.prepare("UPDATE agent_outbox SET status = 'held', issues = ?, error = ? WHERE id = ?").run(`перед отправкой: ${verdict.reason}`, `${PRESEND_MARK} ${verdict.reason}`, id);
        throw new DeskError('CONFLICT', `не отправлено, факт письма не подтвердился: ${verdict.reason}`);
      }
      // the site is as the letter says, its figures moved: today's numbers go, and the queue keeps what went
      if (verdict.body && verdict.body !== item.body) {
        this.db.prepare('UPDATE agent_outbox SET body = ? WHERE id = ?').run(verdict.body, id);
        item.body = verdict.body;
        this.note(`письмо ${lead.name}: цифры скорости обновлены перед отправкой`);
      }
    }
    // US letters go without the portfolio link (with it Gmail put the letter in Spam), also the ones queued before;
    // Polish ones get the lead's link as before. What is kept is what was sent.
    let body = item.region === 'us' ? withoutLinks(item.body) : withTag(item.body, item.lead_id);
    if (item.region === 'us' && portfolioLeft(body)) {
      const why = 'в письме осталась ссылка pages.dev (письма со ссылкой Gmail кладёт в Спам): убери её из текста';
      this.db.prepare("UPDATE agent_outbox SET status = 'held', issues = ? WHERE id = ?").run(why, id);
      throw new DeskError('CONFLICT', `не отправлено: ${why}`);
    }
    const plain = item.region === 'us' ? plainLinkWords(tidySubject(item.subject), body) : { subject: tidySubject(item.subject), body };
    const subject = plain.subject;
    if (plain.body !== body) body = plain.body;
    if (body !== item.body || subject !== item.subject) {
      this.db.prepare('UPDATE agent_outbox SET body = ?, subject = ? WHERE id = ?').run(body, subject, id);
      item.body = body;
      item.subject = subject;
    }
    const boxId: MailboxId = asMailbox(item.mailbox) ?? item.region;
    const { mailer, row } = this.mailer(boxId);
    const label = this.label(boxId);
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
      if (sentUnknown(e)) {
        this.db
          .prepare("UPDATE agent_outbox SET status = 'failed', error = ?, issues = ? WHERE id = ?")
          .run(`${UNSURE_MARK} ${message}`, `${UNSURE_MARK} связь оборвалась, когда сервер уже получал текст: письмо могло уйти. Загляни в «Отправленные» ящика ${label}, прежде чем отправлять снова`, id);
        this.note(`письмо ${lead.name}: неизвестно, ушло ли (${message}) — без проверки «Отправленных» не повторять`);
      } else this.db.prepare("UPDATE agent_outbox SET status = 'failed', error = ? WHERE id = ?").run(message, id);
      const fails = row.fails + 1;
      this.db.prepare('UPDATE agent_mailboxes SET fails = ?, last_error = ?, auto = CASE WHEN ? >= ? THEN 0 ELSE auto END WHERE id = ?').run(fails, message, fails, MAX_FAILS, boxId);
      if (fails >= MAX_FAILS) this.note(`автоотправка (${label}) остановлена: ${MAX_FAILS} сбоя подряд (${message})`);
      const auth = /\b535\b|auth|login|credentials/i.test(message);
      this.ctx.health.fail(`mail.${boxId}`, `отправка писем · ${label}`, {
        error: `${auth ? 'ящик не пускает: ' : ''}${message}`.slice(0, 200),
        hint: auth
          ? 'проверь пароль ящика: Офис → Почта (у Outlook нужен пароль приложения, у Interia — включённый доступ для программ)'
          : fails >= MAX_FAILS ? `автоотправка выключена после ${MAX_FAILS} сбоев: Офис → Почта → проверить соединение` : 'письмо осталось в очереди со статусом «не ушло»',
      });
      throw new DeskError('INTERNAL', `не отправилось: ${message}`);
    }
    this.db.prepare("UPDATE agent_outbox SET status = 'sent', sent_at = ?, error = '', mailbox = ? WHERE id = ?").run(this.now(), boxId, id);
    this.db.prepare("UPDATE agent_mailboxes SET fails = 0, last_error = '' WHERE id = ?").run(boxId);
    this.ctx.health.ok(`mail.${boxId}`, `отправка писем · ${label}`);
    try {
      leads.markSent(lead.id, 'initial', null, null);
    } catch (e) {
      this.ctx.log.warn('outbox: the letter went but the lead could not be marked', e);
    }
    const writer = this.writerId(boxId);
    if (writer !== null) this.svc.addXp(writer, XP_EVENTS.sent, `письмо отправлено: ${lead.name}`, `sent:${id}`);
    this.closeTask(id);
    return this.items();
  }

  /** Real results of the world, a day or a week after the letter: an answer, a call and a deal add experience to the writer; a dead address takes some. Each event once. */
  awardOutcomes(): number {
    let n = 0;
    // only the letters the world answered: every sent letter was walked through each minute (276 of the 350 ms of the step)
    const rows = this.db
      .prepare(
        `SELECT o.id, o.region, o.mailbox, o.lead_id, o.subject, o.body, l.name, l.status, l.email_state AS emailState FROM agent_outbox o JOIN leads l ON l.id = o.lead_id
         WHERE o.status = 'sent' AND (l.status IN ('replied', 'call', 'won') OR l.email_state = 'bad')`,
      )
      .all() as { id: number; region: Region; mailbox: string | null; lead_id: number; subject: string; body: string; name: string; status: string; emailState: string }[];
    const writers = new Map<MailboxId, number | null>();
    for (const r of rows) {
      // the writer of the mailbox the letter went from gets the world's answer
      const box = asMailbox(r.mailbox) ?? r.region;
      let writer = writers.get(box);
      if (writer === undefined) writers.set(box, (writer = this.writerId(box)));
      if (writer === null) continue;
      const before = (this.db.prepare('SELECT COUNT(*) AS n FROM agent_xp WHERE agent_id = ?').get(writer) as { n: number }).n;
      if (['replied', 'call', 'won'].includes(r.status)) {
        this.svc.addXp(writer, XP_EVENTS.replied, `ответил: ${r.name}`, `replied:${r.lead_id}`);
        this.learnFromReply(writer, r);
      }
      if (['call', 'won'].includes(r.status)) this.svc.addXp(writer, XP_EVENTS.call, `созвон: ${r.name}`, `call:${r.lead_id}`);
      if (r.status === 'won') this.svc.addXp(writer, XP_EVENTS.won, `сделка: ${r.name}`, `won:${r.lead_id}`);
      if (r.emailState === 'bad') this.svc.addXp(writer, XP_EVENTS.bounce, `адрес не существует: ${r.name}`, `bounce:${r.lead_id}`);
      const after = (this.db.prepare('SELECT COUNT(*) AS n FROM agent_xp WHERE agent_id = ?').get(writer) as { n: number }).n;
      n += after - before;
    }
    return n;
  }

  /**
   * The system learns from what worked too, not only from mistakes: a letter a lead answered becomes one of the
   * writer's «Что получилось хорошо» — its subject, its topic and how it opened — once per lead. Only a real answer
   * counts (a reply, a call, a deal); an auto-reply or a «no» does not. The owner can take it out like any mark.
   */
  private learnFromReply(writer: number, r: { lead_id: number; subject: string; body: string }): void {
    const tag = `[ответ лида #${r.lead_id}]`;
    if (this.db.prepare("SELECT 1 FROM agent_feedback WHERE agent_id = ? AND verdict = 'good' AND note LIKE ?").get(writer, `${tag}%`)) return;
    const opening = r.body.replace(/\s+/g, ' ').trim().slice(0, 220);
    const note = `${tag} лид ответил на письмо «${r.subject}» (тема: ${letterTopic(r.subject)}). Начало: «${opening}${r.body.length > 220 ? '…' : ''}» — этот заход сработал: держи тот же уровень, тон и длину, факты бери у своего лида.`;
    this.db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, NULL, 'good', ?, ?)").run(writer, note, this.now());
  }

  /**
   * One minute of the autosender, only inside working hours: every mailbox sends its own next letter by itself, at the
   * same time as the others (two US mailboxes send twice as much in the same hour), each with its own pause between
   * its letters and its own day. Poland works the same way in its own hours.
   */
  /**
   * The ready letter to send next: the busiest site first (Google sees visits, ads, a shop, upkeep: activityOf), then
   * the oldest. By id alone, 96 of the first 159 US letters went to sites with no sign of life, and the owner had asked
   * to write first to those who would answer. `parity` keeps the send-time test: that half of the leads goes first.
   */
  private nextToSend(mailbox: string, parity: 0 | 1 | null): { id: number } | undefined {
    const rows = this.db
      .prepare("SELECT o.id, o.lead_id AS leadId, l.screen_detail AS detail FROM agent_outbox o LEFT JOIN leads l ON l.id = o.lead_id WHERE o.mailbox = ? AND o.status = 'ready'")
      .all(mailbox) as { id: number; leadId: number; detail: string | null }[];
    const rank = (r: { leadId: number; detail: string | null }): number => activityOf(parseDetail(r.detail ?? '')?.signals).score;
    const ranked = rows.map((r) => ({ id: r.id, first: parity !== null && r.leadId % 2 === parity ? 1 : 0, busy: rank(r) }));
    ranked.sort((a, b) => b.first - a.first || b.busy - a.busy || a.id - b.id);
    return ranked[0] ? { id: ranked[0].id } : undefined;
  }

  async tick(): Promise<number> {
    let sent = 0;
    const now = this.ctx.clock.now();
    this.awardOutcomes();
    this.closeSettled(now);
    if (now.getTime() - (lastDeclineSweep.get(this.ctx) ?? 0) >= 3_600_000) {
      lastDeclineSweep.set(this.ctx, now.getTime());
      const n = this.settleOldDeclines(now);
      if (n) this.ctx.log.info(`outbox: ${n} leads the writers had declined left the queue`);
    }
    const holidays = this.ctx.settings.get().reverse.mechanics.holidays;
    for (const region of REGIONS) {
      if (!inWindow(region, now, holidays)) continue;
      for (const box of this.rows(region)) {
        if (!box.enabled || !box.verified_at || !box.auto) continue;
        // a computer that cannot read this mailbox's password (it was saved on another one) does not try every minute
        if (!passwordReadable(this.ctx, box.id)) continue;
        const today = this.sentToday(box.id);
        const cap = this.dayOf(box);
        if (today >= cap) continue;
        // the US day is split in two halves for the send-time test: the early half sends at most half the day
        const split = region === 'us';
        const early = split && sendSlotOf(now) === 'early';
        if (early && today >= Math.ceil(cap / 2)) continue;
        const next = this.nextToSend(box.id, split ? (early ? 0 : 1) : null);
        if (!next) continue;
        const last = this.db.prepare("SELECT MAX(sent_at) AS t FROM agent_outbox WHERE mailbox = ? AND status = 'sent'").get(box.id) as { t: string | null };
        if (last.t && now.getTime() - new Date(last.t).getTime() < (MIN_GAP_MIN + (today % 2)) * 60_000) continue;
        try {
          await this.send(next.id, false);
          sent += 1;
        } catch (e) {
          this.ctx.log.warn(`outbox: autosend ${box.id} failed`, e);
        }
      }
    }
    try {
      this.nudge();
    } catch (e) {
      this.ctx.log.warn('outbox: could not pass the turn to the next writer', e);
    }
    return sent;
  }
}
