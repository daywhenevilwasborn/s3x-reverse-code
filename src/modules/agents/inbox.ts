/**
 * Replies to our letters, read from the sending mailbox (IMAP, read-only: messages are fetched with PEEK and never
 * moved, flagged or deleted). A reply marks the lead «replied» and shows a card; a "no" opts the lead out for good
 * (CAN-SPAM); a delivery failure goes to the bounce handling. Nothing is ever sent from here.
 */
import { ImapFlow } from 'imapflow';
import type { AppContext } from '@main/core/context';
import { leadsService } from '../leads/main';
import { contactsIn, isAutoReply, pickSecond } from './autoreply';
import type { Region } from './outbox-types';
import type { AgentsService } from './service';

export type InboxKind = 'bounce' | 'optout' | 'autoreply' | 'reply' | 'ignore';

const EMAIL = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;

/** The reader's own text of a message: what is above the quoted letter, headers and quoting dropped. */
export function ownText(raw: string): string {
  const at = raw.search(/\r?\n\r?\n/);
  const body = (at >= 0 ? raw.slice(at) : raw)
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/<[^>]+>/g, ' ');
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
  return null;
}

const POLL_MS = 5 * 60_000;

export class InboxService {
  private last = 0;
  private busy = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly svc: AgentsService,
    private readonly access: (region: Region) => Access | null,
  ) {}

  private note(text: string): void {
    this.svc.decide('autorun', 'fire', null, null, text);
  }

  /** Called every minute; reads each verified mailbox at most every five minutes. */
  async tick(): Promise<number> {
    const now = this.ctx.clock.now().getTime();
    if (this.busy || now - this.last < POLL_MS) return 0;
    this.busy = true;
    this.last = now;
    let found = 0;
    try {
      for (const region of ['us', 'pl'] as const) {
        const a = this.access(region);
        if (a) found += await this.read(region, a);
      }
    } finally {
      this.busy = false;
    }
    return found;
  }

  private async read(region: Region, a: Access): Promise<number> {
    const client = new ImapFlow({ host: a.host, port: a.port, secure: a.secure, auth: { user: a.user, pass: a.pass }, logger: false, tls: { rejectUnauthorized: a.host !== '127.0.0.1' } });
    const key = `inbox.${region}.uid`;
    let handled = 0;
    await client.connect();
    try {
      const lock = await client.getMailboxLock('INBOX', { readOnly: true });
      try {
        const lastUid = Number(this.svc.meta(key) || 0);
        // the first read looks back 21 days (the letters sent by hand since mid-October), later only at new messages
        const range = lastUid > 0 ? { uid: `${lastUid + 1}:*` } : { since: new Date(this.ctx.clock.now().getTime() - 21 * 86_400_000) };
        let maxUid = lastUid;
        for await (const m of client.fetch(range as never, { uid: true, envelope: true, source: { maxLength: 64_000 } }, { uid: true })) {
          if (m.uid <= lastUid) continue;
          maxUid = Math.max(maxUid, m.uid);
          const from = m.envelope?.from?.[0]?.address ?? '';
          const subject = m.envelope?.subject ?? '';
          const raw = m.source ? m.source.toString('utf8') : '';
          if (await this.handle(region, { from, subject, raw })) handled += 1;
        }
        if (maxUid > lastUid) this.svc.setMeta(key, String(maxUid));
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => undefined);
    }
    return handled;
  }

  /** One message: true when it was about one of our leads. */
  async handle(region: Region, m: { from: string; subject: string; raw: string }): Promise<boolean> {
    const leads = leadsService(this.ctx);
    const text = ownText(m.raw);
    const kind = classify({ from: m.from, subject: m.subject, text, raw: m.raw });
    if (kind === 'ignore') return false;
    if (kind === 'bounce') {
      try {
        const r = leads.bounce({ text: m.raw.slice(0, 20_000) });
        this.note(`возврат письма: ${r.lead.name} (${r.reason})`);
        return true;
      } catch {
        return false;
      }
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
      return true;
    }
    if (kind === 'optout') {
      if (!lead.doNotContact) leads.optOut(lead.id);
      this.note(`отписка: ${lead.name} ответил «${snippet.slice(0, 60)}», больше не пишем`);
      return true;
    }
    if (lead.status === 'replied' || lead.status === 'call' || lead.status === 'won') return false;
    const day = this.ctx.clock.now().toISOString().slice(0, 10);
    leads.update(lead.id, { status: 'replied', notes: `${lead.notes}\nответ [${day}]: ${snippet}`.trim().slice(0, 5000) });
    this.ctx.notifier.show({ title: `Ответ: ${lead.name}`, body: snippet || '(пустой текст)', kind: 'signals', tone: 'new' });
    this.note(`ответ от лида ${lead.name} (${region === 'us' ? 'США' : 'Польша'}): ${snippet.slice(0, 120)}`);
    return true;
  }
}
