/**
 * The mailboxes letters go from: their connection, their password (typed by the owner into the encrypted store, never
 * read back by the window), the day each of them may have, and the checks of where their letters land. A mailbox is a
 * separate platform with its own reputation, so its warm-up and its bounces are counted apart from the others.
 */
import { DeskError } from '@shared/ipc';
import { truncate } from '@shared/text';
import type { AppContext } from '@main/core/context';
import { levelOf, mayGoUnseen, TRUST_WINDOW } from '../cardinal/levels';
import { standingLetters } from '../owner-waits';
import type { AgentsService } from '../service';
import { imapOf } from './imap-host';
import { forgetPassword, mailPassKey, passwordReadable } from './mail-reach';
import { type Mailer, mailerFor } from './mailer';
import { MAILBOX_IDS, type MailboxId, type MailboxInfo, type Region, regionOf, writerSlug } from './outbox-types';
import { markedPlacement, type Place, PLACEMENTS, placementsOf, withPlacement } from './placement';
import { warmupCap, windowNow } from './send-window';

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

const PRESETS: Record<string, { host: string; port: number; secure: boolean; note: string }> = {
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

/** an address as it stands in a text */
export const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

/** a row of agent_mailboxes */
export interface MailboxRow {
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

export class Mailboxes {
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
  label(id: MailboxId): string {
    const n = id.split('.')[1];
    return `${regionOf(id) === 'us' ? 'США' : 'Польша'}${n ? ` · ящик ${n}` : ''}`;
  }

  /** One mailbox. The region's first one is made on first use; extra ones exist only after addMailbox. */
  row(id: MailboxId): MailboxRow {
    if (id === 'us' || id === 'pl') {
      const d = id === 'us' ? { preset: 'proton', ...PRESETS['proton']!, perDay: 5 } : { preset: 'outlook', ...PRESETS['outlook']!, perDay: 3 };
      this.db.prepare('INSERT OR IGNORE INTO agent_mailboxes (id, region, preset, host, port, secure, per_day) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, id, d.preset, d.host, d.port, d.secure ? 1 : 0, d.perDay);
    }
    const r = this.db.prepare('SELECT * FROM agent_mailboxes WHERE id = ?').get(id) as MailboxRow | undefined;
    if (!r) throw new DeskError('NOT_FOUND', 'такого ящика нет');
    return r;
  }

  /** The mailboxes of a region (or all), the first one of each region first. */
  rows(region?: Region): MailboxRow[] {
    this.row('us');
    this.row('pl');
    const all = (this.db.prepare('SELECT * FROM agent_mailboxes').all() as MailboxRow[]).sort((a, b) => MAILBOX_IDS.indexOf(a.id) - MAILBOX_IDS.indexOf(b.id));
    return region ? all.filter((r) => r.region === region) : all;
  }

  sentToday(id: MailboxId): number {
    const day = this.now().slice(0, 10);
    return (this.db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE mailbox = ? AND status = 'sent' AND substr(sent_at, 1, 10) = ?").get(id, day) as { n: number }).n;
  }

  writer(id: MailboxId) {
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

  writerId(id: MailboxId): number | null {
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
  dayOf(r: MailboxRow): number {
    return Math.min(this.capToday(r.id, r.per_day), this.writerLayerCap(r.id));
  }

  list(): MailboxInfo[] {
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
  add(region: Region): MailboxInfo[] {
    const used = new Set(this.rows(region).map((r) => r.id));
    const free = MAILBOX_IDS.find((id) => regionOf(id) === region && !used.has(id));
    if (!free) throw new DeskError('LIMIT', 'у региона уже 4 ящика');
    this.db.prepare("INSERT INTO agent_mailboxes (id, region, preset, host, port, secure, per_day) VALUES (?, ?, 'custom', '', 587, 0, 5)").run(free, region);
    // every mailbox has its own writer, with its own level and training
    this.svc.ensureWriter(writerSlug(free));
    this.note(`добавлен ящик: ${this.label(free)}, у него свой автор писем`);
    return this.list();
  }

  /** Removes an extra mailbox with its password. Its sent letters stay in the history; a new mailbox in the same slot starts its warm-up from zero. */
  remove(id: MailboxId): MailboxInfo[] {
    if (id === regionOf(id)) throw new DeskError('CONFLICT', 'первый ящик региона не удаляется: его можно выключить');
    this.row(id);
    this.ctx.secrets.clear(mailPassKey(id));
    forgetPassword(this.ctx, id);
    // letters still waiting go to the region's first mailbox (they were written to the same rules); the sent ones keep the trace
    this.db.prepare("UPDATE agent_outbox SET mailbox = ? WHERE mailbox = ? AND status IN ('ready', 'held', 'failed')").run(regionOf(id), id);
    this.db.prepare('UPDATE agent_outbox SET mailbox = ? WHERE mailbox = ?').run(`${id}~${this.now().slice(0, 10)}`, id);
    this.db.prepare('DELETE FROM agent_mailboxes WHERE id = ?').run(id);
    this.svc.dropWriter(writerSlug(id));
    this.note(`удалён ящик: ${this.label(id)}`);
    return this.list();
  }

  save(input: MailboxSave): MailboxInfo[] {
    const id = input.id ?? input.region;
    if (!id) throw new DeskError('VALIDATION', 'какой ящик сохранить?');
    const before = this.row(id);
    this.db
      .prepare('UPDATE agent_mailboxes SET preset = ?, host = ?, port = ?, secure = ?, user = ?, from_name = ?, from_email = ?, per_day = ?, enabled = ? WHERE id = ?')
      .run(input.preset ?? 'custom', input.host.trim(), input.port, input.secure ? 1 : 0, input.user.trim(), input.fromName.trim() || 'Lulu', input.fromEmail.trim(), input.perDay, input.enabled ? 1 : 0, id);
    if (input.password) {
      this.ctx.secrets.set(mailPassKey(id), input.password);
      forgetPassword(this.ctx, id);
    }
    // other access data or a new password: the connection must be checked again, and the autosender stops until it is
    if (input.password || before.host !== input.host.trim() || before.port !== input.port || before.user !== input.user.trim() || before.secure !== (input.secure ? 1 : 0)) {
      this.db.prepare("UPDATE agent_mailboxes SET verified_at = NULL, auto = 0, fails = 0, last_error = '' WHERE id = ?").run(id);
    }
    if (!input.enabled) this.db.prepare('UPDATE agent_mailboxes SET auto = 0 WHERE id = ?').run(id);
    return this.list();
  }

  clearPassword(id: MailboxId): MailboxInfo[] {
    this.row(id);
    this.ctx.secrets.clear(mailPassKey(id));
    forgetPassword(this.ctx, id);
    this.db.prepare('UPDATE agent_mailboxes SET verified_at = NULL, auto = 0 WHERE id = ?').run(id);
    return this.list();
  }

  /** The autosender may be switched on only for a mailbox whose connection was checked. */
  setAuto(id: MailboxId, on: boolean): MailboxInfo[] {
    const r = this.row(id);
    if (on && (!r.enabled || !r.verified_at)) throw new DeskError('CONFLICT', 'сначала включи ящик и проверь соединение');
    this.db.prepare('UPDATE agent_mailboxes SET auto = ?, fails = 0 WHERE id = ?').run(on ? 1 : 0, id);
    this.note(`автоотправка (${this.label(id)}) ${on ? 'включена' : 'выключена'}`);
    return this.list();
  }

  /** Login for reading replies (IMAP) of an enabled, checked mailbox; null when it cannot be read. */
  imapAccess(id: MailboxId): { host: string; port: number; secure: boolean; user: string; pass: string } | null {
    const row = this.db.prepare('SELECT * FROM agent_mailboxes WHERE id = ?').get(id) as MailboxRow | undefined;
    if (!row) return null;
    // the reply reader asks every round: an unreadable password is not tried again each time (each try logs a warning)
    const pass = passwordReadable(this.ctx, id) ? this.ctx.secrets.get(mailPassKey(id)) : null;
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

  mailer(id: MailboxId): { mailer: Mailer; row: MailboxRow } {
    const row = this.row(id);
    const pass = this.ctx.secrets.get(mailPassKey(id));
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
    return this.list();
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
    return this.list();
  }

  /** Where the owner found the copy. */
  placementMark(id: MailboxId, at: string, where: Place): MailboxInfo[] {
    const next = markedPlacement(placementsOf(this.db), id, at, where);
    if (!next) throw new DeskError('NOT_FOUND', 'такой проверки нет');
    this.svc.setMeta(PLACEMENTS, next);
    return this.list();
  }
}
