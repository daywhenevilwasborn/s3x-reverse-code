/**
 * Replies to our letters, read from the sending mailbox (IMAP, read-only: messages are fetched with PEEK and never
 * moved, flagged or deleted). A reply marks the lead «replied» and shows a card; a "no" opts the lead out for good
 * (CAN-SPAM); a delivery failure goes to the bounce handling. Mail of Useme that the owner's private mailbox forwards
 * here goes to his offers (bids/useme-mail.ts). Nothing is ever sent from here.
 */
import { ImapFlow } from 'imapflow';
import type { AppContext } from '@main/core/context';
import { isUsemeMail, usemeMail } from '@modules/bids/api';
import { leadsService } from '@modules/leads/api';
import { contactsIn, isAutoReply, pickSecond } from './autoreply';
import { mailText } from './mime-text';
import { asMailbox, regionOf, writerSlug, type MailboxId, type Region } from './outbox-types';
import type { AgentsService } from '../service';
import { OutboxService } from './outbox';
import { DEAD_ADDRESS } from '@shared/site-mail';

export type InboxKind = 'bounce' | 'optout' | 'autoreply' | 'reply' | 'ignore';

const EMAIL = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;

/** An answer sent as HTML only: its lines, without the letter it quotes. */
const wordsOf = (html: string): string =>
  html
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<blockquote\b[\s\S]*$/i, '')
    .replace(/<br\b[^>]*>|<\/(?:p|div|li|tr)>/gi, '\n')
    .replace(/&nbsp;/gi, ' ');

/** The reader's own text of a message: what is above the quoted letter, headers and quoting dropped. */
export function ownText(raw: string): string {
  const { plain, html } = mailText(raw);
  const body = (plain.trim() ? plain : wordsOf(html)).replace(/<[^>]+>/g, ' ');
  const lines: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*>/.test(line)) continue;
    if (/^\s*(?:On .{5,120} wrote:|W dniu .{5,120} pisze:|-{2,}\s*Original Message|From: )/i.test(line)) break;
    if (/^--[\w=.-]{6,}/.test(line) || /^Content-[\w-]+:/i.test(line)) continue;
    lines.push(line);
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** What kind of message it is, from the sender, the subject and the reader's own words. */
export function classify(msg: { from: string; subject: string; text: string; raw?: string }): InboxKind {
  const from = msg.from.toLowerCase();
  if (/mailer-daemon|postmaster|mail delivery/.test(from) || /undeliver|delivery status notification|returned mail|delivery failure|niedostarcz/i.test(msg.subject)) return 'bounce';
  // an auto-reply is not an answer, but it is not nothing: the lead keeps the other channel it names (autoreply.ts)
  if (isAutoReply(msg)) return 'autoreply';
  const own = msg.text.trim().split(/\n/).slice(0, 3).join(' ').trim();
  if (/^(?:no\b|nope\b|nie\b|stop\b|unsubscribe\b|remove me\b|not interested\b|no thanks?\b|nie,? dzi[eę]kuj|nie jeste[sś]my zainteresowan|please (?:remove|stop))/i.test(own)) return 'optout';
  return 'reply';
}

interface Access {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

/** IMAP of the mailbox the letters are sent from (same login as SMTP). */
export function imapOf(preset: string): { host: string; port: number; secure: boolean } | null {
  if (preset === 'proton') return { host: '127.0.0.1', port: 1143, secure: false };
  if (preset === 'outlook') return { host: 'outlook.office365.com', port: 993, secure: true };
  if (preset === 'gmail') return { host: 'imap.gmail.com', port: 993, secure: true };
  if (preset === 'wp') return { host: 'imap.wp.pl', port: 993, secure: true };
  if (preset === 'interia') return { host: 'poczta.interia.pl', port: 993, secure: true };
  if (preset === 'onet') return { host: 'imap.poczta.onet.pl', port: 993, secure: true };
  if (preset === 'gmx') return { host: 'imap.gmx.com', port: 993, secure: true };
  if (preset === 'aol') return { host: 'imap.aol.com', port: 993, secure: true };
  if (preset === 'yahoo') return { host: 'imap.mail.yahoo.com', port: 993, secure: true };
  return null;
}

const POLL_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

/**
 * Where a folder is read from. A message's number means something only together with the folder's own stamp
 * (UIDVALIDITY): after a new login Proton Bridge numbers the whole mailbox again, and «everything after №30» silently
 * skipped the answers numbered 1–30. Another stamp (or a counter behind our number) = read by date, from a day before
 * the last good read. A number kept from before the stamps = three days back, once.
 */
export function readFrom(
  known: { uid: number; stamp: string | null; at: string | null },
  box: { stamp: string; uidNext: number },
  days: number,
  now: Date,
): { uid: number; since: Date | null; renumbered: boolean } {
  if (known.uid <= 0) return { uid: 0, since: new Date(now.getTime() - days * DAY_MS), renumbered: false };
  const behind = box.uidNext > 0 && box.uidNext <= known.uid;
  if (known.stamp === box.stamp && !behind) return { uid: known.uid, since: null, renumbered: false };
  const last = known.at ? Date.parse(known.at) : NaN;
  return { uid: 0, since: new Date(Number.isFinite(last) ? last - DAY_MS : now.getTime() - 3 * DAY_MS), renumbered: known.stamp !== null || behind };
}

export class InboxService {
  private last = 0;
  private busy = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly svc: AgentsService,
    /** the mailboxes whose replies can be read, and the login of each */
    private readonly boxes: () => { id: string; region: Region; label: string; access: Access | null }[],
  ) {}

  private note(text: string): void {
    this.svc.ownerDesk.decide('autorun', 'fire', null, null, text);
  }

  /** Called every minute; reads each verified mailbox at most every five minutes. */
  async tick(): Promise<number> {
    const now = this.ctx.clock.now().getTime();
    if (this.busy || now - this.last < POLL_MS) return 0;
    this.busy = true;
    this.last = now;
    let found = 0;
    try {
      for (const box of this.boxes()) {
        const a = box.access;
        if (!a) continue;
        const label = `чтение входящих · ${box.label}`;
        try {
          found += await this.read(box.id, box.region, a);
          this.ctx.health.ok(`inbox.${box.id}`, label);
        } catch (e) {
          // one region failing must not hide the other; leads' replies are the most expensive thing to miss
          const message = String(e instanceof Error ? e.message : e).slice(0, 160);
          const bridge = a.host === '127.0.0.1';
          this.ctx.health.fail(`inbox.${box.id}`, label, {
            error: message,
            hint: bridge ? 'запущен ли Proton Mail Bridge? без него ответы лидов не видны' : 'проверь пароль и доступ для программ: Офис → Почта',
            after: 2,
          });
        }
      }
    } finally {
      this.busy = false;
    }
    return found;
  }

  private async read(id: string, region: Region, a: Access): Promise<number> {
    const client = new ImapFlow({ host: a.host, port: a.port, secure: a.secure, auth: { user: a.user, pass: a.pass }, logger: false, tls: { rejectUnauthorized: a.host !== '127.0.0.1' } });
    let handled = 0;
    await client.connect();
    try {
      // the first mailbox of a region keeps its old key (inbox.us.uid), so nothing already read is read again;
      // the first read looks back 21 days (the letters sent by hand since mid-October), later only at new messages
      const folders: { path: string; key: string; days: number }[] = [{ path: 'INBOX', key: `inbox.${id}.uid`, days: 21 }];
      // the Spam folder too. 101 letters, 0 answers, and the reader had looked in INBOX only: a lead's answer
      // or a bounce the mailbox filed as spam was never seen. Its first read looks back to the first letters (45 days).
      // Proton Bridge may not flag its «Spam» with \Junk: then the folder is found by its name
      const boxes = await client.list();
      const junk = boxes.find((f) => f.specialUse === '\\Junk') ?? boxes.find((f) => /^(?:spam|junk|bulk mail)$/i.test(f.path));
      this.svc.setMeta(`inbox.${id}.folders`, ['INBOX', junk?.path ?? '(спама нет)'].join(', '));
      if (junk) folders.push({ path: junk.path, key: `inbox.${id}.junk.uid`, days: 45 });
      for (const f of folders) handled += await this.readFolder(client, f, id, region);
    } finally {
      await client.logout().catch(() => undefined);
    }
    return handled;
  }

  private async readFolder(client: ImapFlow, f: { path: string; key: string; days: number }, id: string, region: Region): Promise<number> {
    let handled = 0;
    const lock = await client.getMailboxLock(f.path, { readOnly: true });
    try {
      const now = this.ctx.clock.now();
      const box = client.mailbox ? { stamp: String(client.mailbox.uidValidity ?? ''), uidNext: Number(client.mailbox.uidNext ?? 0) } : { stamp: '', uidNext: 0 };
      const known = { uid: Number(this.svc.meta(f.key) || 0), stamp: this.svc.meta(`${f.key}.stamp`), at: this.svc.meta(`${f.key}.at`) };
      const { uid: lastUid, since, renumbered } = readFrom(known, box, f.days, now);
      if (renumbered) this.ctx.log.info(`inbox: ${f.path} of ${id} was numbered anew, read again since ${since?.toISOString() ?? '?'}`);
      const range = since ? { since } : { uid: `${lastUid + 1}:*` };
      let maxUid = lastUid;
      for await (const m of client.fetch(range as never, { uid: true, envelope: true, source: { maxLength: 64_000 } }, { uid: true })) {
        if (m.uid <= lastUid) continue;
        maxUid = Math.max(maxUid, m.uid);
        const from = m.envelope?.from?.[0]?.address ?? '';
        const subject = m.envelope?.subject ?? '';
        const raw = m.source ? m.source.toString('utf8') : '';
        if (await this.handle((asMailbox(id) ?? region), { from, subject, raw, at: new Date(m.envelope?.date ?? this.ctx.clock.now()) })) handled += 1;
      }
      // read by date = everything the folder held is behind us, also when nothing in it was recent
      const reached = since ? Math.max(maxUid, box.uidNext - 1) : maxUid;
      if (reached !== known.uid) this.svc.setMeta(f.key, String(reached));
      this.svc.setMeta(`${f.key}.stamp`, box.stamp);
      this.svc.setMeta(`${f.key}.at`, now.toISOString());
    } finally {
      lock.release();
    }
    return handled;
  }

  /** The lead's address is dead: move it to the site's next live one and queue the same letter there, held. */
  private async recover(leadId: number, dead: string, why: string): Promise<void> {
    try {
      const next = await leadsService(this.ctx).addresses.recoverAddress(leadId, why);
      if (!next) {
        this.note(`другого живого адреса на сайте нет: ${why}`);
        return;
      }
      const queued = new OutboxService(this.ctx, this.svc).resendToNewAddress(leadId, dead, why);
      if (queued) this.ctx.notifier.show({ title: 'Письмо не дошло: есть другой адрес', body: `${dead} мёртв, то же письмо ждёт отправки на ${next}: Офис → письма`, kind: 'signals', tone: 'new' });
    } catch (error) {
      this.ctx.log.warn('inbox: could not move a lead to its other address', error);
    }
  }

  /** One message: true when it was about one of our leads. */
  /** `box` = the mailbox the message arrived in: its own writer drafts the answer. */
  async handle(box: MailboxId, m: { from: string; subject: string; raw: string; at?: Date | undefined }): Promise<boolean> {
    // Useme's own mail, forwarded here by the owner's private mailbox: about his offers, never about a lead
    const { plain, html } = mailText(m.raw);
    if (isUsemeMail(m.from, plain || html)) {
      usemeMail(this.ctx, { from: m.from, subject: m.subject, text: html || plain, at: m.at ?? this.ctx.clock.now() });
      return false;
    }
    const region = regionOf(box);
    const leads = leadsService(this.ctx);
    const text = ownText(m.raw);
    const kind = classify({ from: m.from, subject: m.subject, text, raw: m.raw });
    if (kind === 'ignore') return false;
    if (kind === 'bounce') {
      let r: ReturnType<typeof leads.addresses.bounce>;
      try {
        r = leads.addresses.bounce({ text: m.raw.slice(0, 20_000), at: m.at });
      } catch {
        return false;
      }
      if (r.known) return false;
      this.note(`возврат письма: ${r.lead.name} (${r.reason})`);
      // a dead box is not a dead business: the site's other live address gets the same letter, held for the owner
      if (r.reason === 'no_user') await this.recover(r.lead.id, r.address ?? '', 'ящика нет (письмо вернулось)');
      return true;
    }
    const addr = (EMAIL.exec(m.from)?.[0] ?? '').toLowerCase();
    if (!addr) return false;
    const row = this.ctx.db
      .prepare("SELECT id FROM leads WHERE lower(contact) LIKE ? OR id IN (SELECT lead_id FROM agent_outbox WHERE lower(to_addr) = ?) ORDER BY id LIMIT 1")
      .get(`%${addr}%`, addr) as { id: number } | undefined;
    if (!row) return false;
    const lead = leads.get(row.id);
    const snippet = text.replace(/\s+/g, ' ').slice(0, 220);
    if (kind === 'autoreply') {
      // a real answer that came before stays the real answer
      if (lead.status === 'replied' || lead.status === 'call' || lead.status === 'won' || lead.autoReplyAt) return false;
      const found = contactsIn(text, { emails: [addr] });
      const second = pickSecond(found);
      const phones = found.filter((f) => f.channel === 'phone').map((f) => f.value);
      const links = found.filter((f) => f.channel !== 'phone').map((f) => f.value);
      const r = leads.autoReply(lead.id, { snippet: text, links, second: second && second.channel !== 'phone' ? { channel: second.channel, value: second.value } : null, phones });
      const where = r.second ? `, есть второй канал: ${r.second}` : r.duplicateOf ? `, их ${second?.channel} уже есть лидом #${r.duplicateOf}` : ', другого канала в нём нет';
      if (r.second) this.ctx.notifier.show({ title: `Автоответ: ${lead.name}`, body: `Письмо не прочитали. Можно написать в ${r.second}: текст на экране «Сегодня»`, kind: 'signals', tone: 'new' });
      this.note(`автоответ от лида ${lead.name}${where}`);
      // (Velvetloom): «This email address is no longer valid» — the box is dead, the site may show a live one
      const dead = DEAD_ADDRESS.exec(text);
      if (dead) {
        leads.addresses.deadAddress(lead.id, dead[0]);
        if (r.second !== 'email') await this.recover(lead.id, addr, `автоответ «${dead[0]}»`);
      }
      return true;
    }
    if (kind === 'optout') {
      // the same «no», read a second time
      if (lead.doNotContact && lead.status === 'lost') return false;
      if (!lead.doNotContact) leads.addresses.optOut(lead.id);
      this.note(`отписка: ${lead.name} ответил «${snippet.slice(0, 60)}», больше не пишем`);
      return true;
    }
    if (lead.status === 'replied' || lead.status === 'call' || lead.status === 'won') return false;
    // an answer already in the lead's notes, read a second time: the owner may have closed the lead since
    if (snippet && lead.notes.includes(`]: ${snippet}`)) return false;
    const day = this.ctx.clock.now().toISOString().slice(0, 10);
    leads.update(lead.id, { status: 'replied', notes: `${lead.notes}\nответ [${day}]: ${snippet}`.trim().slice(0, 5000) });
    this.ctx.notifier.show({ title: `Ответ: ${lead.name}`, body: snippet || '(пустой текст)', kind: 'signals', tone: 'new' });
    this.note(`ответ от лида ${lead.name} (${region === 'us' ? 'США' : 'Польша'}): ${snippet.slice(0, 120)}`);
    // a draft answer is ready by the time the owner looks (the letters writer of the region; sending stays by hand)
    const all = this.svc.overview();
    const writer = all.find((a) => a.slug === writerSlug(box)) ?? all.find((a) => a.slug === writerSlug(region));
    if (writer) {
      try {
        this.svc.createTask(writer.id, `Ответ лиду #${lead.id}: ${lead.name}`, `Лид ответил на наше письмо: «${snippet.slice(0, 400)}». Черновик ответа, ничего не отправлять.`, { duty: true });
      } catch {
        // the task could not be made (agent gone): the card and the notice are still there
      }
    }
    return true;
  }
}
