import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import { likePattern, searchText } from '@main/db/util';
import { extractEmail, parseBounce, SENDER_SIDE, type BounceReason, type EmailState } from '@shared/email';
import { contactPages, mailsOnPage, mailTier, rankMails, spareLine, sparesOf, SPARE_PREFIX } from '@shared/site-mail';
import type { checkEmail } from './email-check';
import type { BounceResult, Lead, VerifyQueueResult } from './contract';
import type { LeadsService, LeadsServiceDeps } from './service';
import { readCappedText } from '@main/web/body';
import { TooLongToRead, withinTime } from '@main/web/within-time';

/** The line a bounce leaves in the lead's notes, by its reason. */
const BOUNCE_NOTE: Record<BounceReason, string> = {
  no_user: 'письмо вернулось: такого ящика нет, адрес больше не используем',
  spam_filter: 'письмо вернулось: спам-фильтр их почты отклонил письмо (ящик есть); писать другим каналом',
  mailbox_full: 'письмо вернулось: ящик переполнен, попробовать позже',
  other: 'письмо вернулось (причина не определена)',
};

/**
 * The leads' addresses, part of the leads service: checking an address (DNS and SMTP), the spare addresses found on a
 * lead's site and the switch to one, bounces, dead addresses, opt-outs and the suppression list.
 */
export class LeadAddresses {
  constructor(
    private readonly svc: LeadsService,
    private readonly deps: LeadsServiceDeps,
    private checker: typeof checkEmail,
  ) {}

  private appendNote(lead: Lead, line: string): string {
    return `${lead.notes ? `${lead.notes}\n` : ''}[${this.svc.today()}] ${line}`.slice(0, 5000);
  }

  /** The real address check (DNS and SMTP), connected by the module's start(). */
  checkWith(checker: typeof checkEmail): void {
    this.checker = checker;
  }

  /* ---------- address checks, bounces, opt-outs ---------- */

  private setEmailState(id: number, state: EmailState, detail: string): void {
    const now = nowIso(this.deps.clock);
    this.deps.db.prepare('UPDATE leads SET email_state = ?, email_checked_at = ?, email_detail = ?, updated_at = ? WHERE id = ?').run(state, now, detail.slice(0, 200), now, id);
  }

  suppress(email: string, reason: string): void {
    this.deps.db.prepare('INSERT OR IGNORE INTO suppressions (email, reason, added_on) VALUES (?, ?, ?)').run(email.toLowerCase(), reason, this.svc.today());
  }

  isSuppressed(contact: string): boolean {
    const email = extractEmail(contact);
    return email !== null && this.deps.db.prepare('SELECT 1 FROM suppressions WHERE email = ?').get(email) !== undefined;
  }

  /** The lead whose contact holds this address (several leads can share a domain, the full address must match). */
  findByAddress(address: string): Lead | null {
    const wanted = address.toLowerCase();
    const rows = this.deps.db.prepare("SELECT id FROM leads WHERE search_text LIKE ? ESCAPE '\\' ORDER BY updated_at DESC").all(likePattern(wanted)) as { id: number }[];
    for (const { id } of rows) {
      const lead = this.svc.get(id);
      if (extractEmail(lead.contact) === wanted) return lead;
    }
    return null;
  }

  async verifyEmail(id: number): Promise<Lead> {
    const lead = this.svc.get(id);
    const address = extractEmail(lead.contact);
    if (!address) throw new DeskError('VALIDATION', 'this lead has no e-mail address in its contact');
    const o = this.deps.settings.section('outreach');
    const helo = o.heloHost || o.senderEmail.split('@')[1] || 'localhost';
    const result = await this.checker(address, o.senderEmail || `postmaster@${helo}`, helo);
    this.setEmailState(id, result.state, result.detail);
    this.deps.activity.add('leads', 'lead.email_checked', { name: lead.name, state: result.state }, id);
    return this.svc.get(id);
  }

  /** Checks the queued e-mail leads whose address has not been looked at yet (a few at a time; each check is a network round trip). */
  async verifyQueue(limit = 15): Promise<VerifyQueueResult> {
    // a refusal about our own network was once read as «the address is blocked» (5.7.25, RBL): it says nothing about theirs
    const wrong = this.deps.db.prepare("SELECT id, email_detail FROM leads WHERE email_state = 'blocked' AND email_detail NOT LIKE 'spam_filter:%'").all() as { id: number; email_detail: string }[];
    for (const r of wrong) if (SENDER_SIDE.test(r.email_detail)) this.deps.db.prepare("UPDATE leads SET email_state = 'unknown', email_detail = ? WHERE id = ?").run(`the server refused this network: ${r.email_detail}`.slice(0, 200), r.id);
    const rows = this.deps.db
      .prepare("SELECT id FROM leads WHERE channel = 'email' AND status = 'queued' AND email_state = 'unknown' AND email_checked_at IS NULL AND do_not_contact = 0 ORDER BY screen_score DESC, id LIMIT ?")
      .all(limit) as { id: number }[];
    const results: VerifyQueueResult['results'] = [];
    for (let i = 0; i < rows.length; i += 3) {
      const done = await Promise.all(
        rows.slice(i, i + 3).map(async ({ id }) => {
          try {
            const lead = await this.verifyEmail(id);
            return { id, name: lead.name, state: lead.emailState };
          } catch {
            return null;
          }
        }),
      );
      for (const r of done) if (r) results.push(r);
    }
    return { checked: results.length, results };
  }

  /* ---------- which address ---------- */

  /** The addresses the lead's own site shows now (home page and up to two contact pages), best first; [] when it cannot be read. */
  async siteMails(url: string): Promise<string[]> {
    const read = async (u: string): Promise<{ html: string; final: string } | null> => {
      try {
        const res = await this.deps.http(u, {
          headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' },
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) return null;
        return { html: await readCappedText(res, 600_000), final: res.url || u };
      } catch {
        return null;
      }
    };
    const start = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    const home = (await read(start)) ?? (start.startsWith('https://') ? await read(start.replace(/^https:/, 'http:')) : null);
    if (!home) return [];
    try {
      const { found, pages } = withinTime(() => ({ found: mailsOnPage(home.html), pages: contactPages(home.html, home.final) }));
      for (const u of pages) {
        const page = await read(u);
        if (page) found.push(...withinTime(() => mailsOnPage(page.html)));
      }
      return rankMails(found, home.final);
    } catch (error) {
      if (error instanceof TooLongToRead) return [];
      throw error;
    }
  }

  /** The other addresses to try for this lead: the ones the finder kept, else the ones its site shows now (read once, kept). */
  private async sparesFor(lead: Lead): Promise<string[]> {
    const current = extractEmail(lead.contact);
    let spares = sparesOf(lead.notes);
    if (spares === null) {
      if (!this.svc.site.hasOwnSite(lead)) return [];
      const site = await this.siteMails(lead.url);
      spares = site.filter((m) => m !== current);
      const fresh = this.svc.get(lead.id);
      const kept = fresh.notes.split('\n').filter((l) => !l.startsWith(SPARE_PREFIX));
      this.deps.db.prepare('UPDATE leads SET notes = ? WHERE id = ?').run([...kept, spareLine(spares) || `${SPARE_PREFIX} —`].join('\n').slice(0, 5000), lead.id);
    }
    const suppressed = (m: string) => this.deps.db.prepare('SELECT 1 FROM suppressions WHERE email = ?').get(m) !== undefined;
    return spares.filter((m) => m !== current && !suppressed(m));
  }

  /** The lead's e-mail is now `next`: the old one is written down with the reason, the new one is not checked yet. */
  private switchAddress(lead: Lead, next: string, why: string): Lead {
    const old = extractEmail(lead.contact);
    const contact = old ? lead.contact.replace(new RegExp(old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), next) : `${next}  ${lead.contact}`.trim();
    const spares = (sparesOf(lead.notes) ?? []).filter((m) => m !== next && m !== old);
    const kept = lead.notes.split('\n').filter((l) => !l.startsWith(SPARE_PREFIX));
    const notes = [...kept, `[${this.svc.today()}] адрес заменён: ${old ?? '—'} → ${next} (${why})`, spareLine(spares) || `${SPARE_PREFIX} —`].join('\n').slice(0, 5000);
    const now = nowIso(this.deps.clock);
    this.deps.db
      .prepare("UPDATE leads SET contact = ?, search_text = ?, notes = ?, email_state = 'unknown', email_checked_at = NULL, email_detail = '', updated_at = ? WHERE id = ?")
      .run(contact, searchText(lead.name, lead.url, contact, lead.niche, lead.city, notes), notes, now, lead.id);
    this.deps.activity.add('leads', 'lead.address_switched', { name: lead.name, from: old ?? '', to: next }, lead.id);
    return this.svc.get(lead.id);
  }

  /** The first spare that is not known to be dead (each is asked once); null when none is left. */
  private async nextLiveSpare(lead: Lead): Promise<string | null> {
    const o = this.deps.settings.section('outreach');
    const helo = o.heloHost || o.senderEmail.split('@')[1] || 'localhost';
    for (const m of await this.sparesFor(lead)) {
      const r = await this.checker(m, o.senderEmail || `postmaster@${helo}`, helo);
      if (r.state !== 'bad' && r.state !== 'blocked') return m;
    }
    return null;
  }

  /**
   * The last look at the address before the first letter goes. An address never checked is checked now; a dead one
   * gives way to the site's next live address; a technical box (webmaster@, postmaster@) gives way to one a person reads.
   * `ok: false` = no address of this business takes mail: the letter does not go.
   */
  async confirmAddress(id: number): Promise<{ ok: boolean; address: string | null; switched: string | null; reason: string }> {
    let lead = this.svc.get(id);
    const address = extractEmail(lead.contact);
    if (!address) return { ok: false, address: null, switched: null, reason: 'в контакте нет адреса' };
    let switched: string | null = null;
    if (mailTier(address) === 2) {
      const better = (await this.sparesFor(lead)).find((m) => mailTier(m) < 2);
      if (better) {
        lead = this.switchAddress(lead, better, `${address} — технический ящик, его читает веб-мастер, а не владелец`);
        switched = address;
      }
    }
    if (lead.emailCheckedAt === null) lead = await this.verifyEmail(id);
    if (lead.emailState === 'bad' || lead.emailState === 'blocked') {
      const dead = extractEmail(lead.contact)!;
      const spare = await this.nextLiveSpare(lead);
      if (!spare) return { ok: false, address: dead, switched, reason: `адрес ${dead} не принимает почту (${lead.emailDetail.slice(0, 80)}), других живых адресов на сайте нет` };
      this.suppress(dead, `dead before the first letter: ${lead.emailDetail.slice(0, 80)}`);
      lead = this.switchAddress(lead, spare, `${dead} не принимает почту`);
      switched = switched ?? dead;
      lead = await this.verifyEmail(id);
    }
    return { ok: true, address: extractEmail(lead.contact), switched, reason: '' };
  }

  /**
   * The address our letter went to is dead (a bounce «no such mailbox», an auto-reply «this address is no longer valid»).
   * When the site shows another live address, the lead moves to it and is open for one letter again (the first one reached
   * nobody); the caller queues the same letter there, held for the owner. Null when there is none.
   */
  async recoverAddress(id: number, why: string): Promise<string | null> {
    const lead = this.svc.get(id);
    const dead = extractEmail(lead.contact);
    const spare = await this.nextLiveSpare(lead);
    if (!spare) return null;
    if (dead) this.suppress(dead, why.slice(0, 80));
    this.switchAddress(lead, spare, why);
    // the do-not-contact mark of a bounce was about the dead box, not the business: the dead box stays suppressed
    this.deps.db.prepare("UPDATE leads SET do_not_contact = 0, status = 'paused', next_followup_on = NULL WHERE id = ? AND status NOT IN ('replied', 'call', 'won', 'lost')").run(id);
    return spare;
  }

  /**
   * A message came back. A dead mailbox pauses the lead for good and puts the address on the do-not-contact list;
   * a spam filter or a full mailbox only pauses it (the address is fine, the way in is not).
   * `at` = when the message arrived: a message read a second time (the mailbox was numbered anew) changes nothing.
   */
  bounce(input: { text?: string | undefined; leadId?: number | undefined; reason?: BounceReason | undefined; at?: Date | undefined }): BounceResult {
    const parsed = input.text ? parseBounce(input.text) : { reason: 'other' as BounceReason, address: null };
    const reason = input.reason ?? parsed.reason;
    const lead = input.leadId ? this.svc.find(input.leadId) : parsed.address ? this.findByAddress(parsed.address) : null;
    if (!lead) throw new DeskError('NOT_FOUND', parsed.address ? `no lead has the address ${parsed.address}` : 'lead not found');
    const address = parsed.address ?? extractEmail(lead.contact);
    if (input.at && this.deps.db.prepare("SELECT 1 FROM activity WHERE kind = 'lead.bounced' AND ref_id = ? AND at >= ?").get(lead.id, input.at.toISOString())) return { lead, reason, address, known: true };
    this.svc.update(lead.id, { status: 'paused', nextFollowUpOn: null, notes: this.appendNote(lead, BOUNCE_NOTE[reason]) });
    const state: EmailState = reason === 'no_user' ? 'bad' : reason === 'mailbox_full' ? 'risky' : 'blocked';
    this.setEmailState(lead.id, state, address ? `${reason}: ${address}` : reason);
    if (reason === 'no_user') {
      this.deps.db.prepare('UPDATE leads SET do_not_contact = 1 WHERE id = ?').run(lead.id);
      if (address) this.suppress(address, 'bounce: no such mailbox');
    }
    this.deps.activity.add('leads', 'lead.bounced', { name: lead.name, reason }, lead.id);
    return { lead: this.svc.get(lead.id), reason, address };
  }

  /** An auto-reply said the address itself is dead («no longer valid»): nothing goes there again; the business is not closed. */
  deadAddress(id: number, detail: string): Lead {
    const lead = this.svc.get(id);
    const address = extractEmail(lead.contact);
    this.setEmailState(id, 'bad', `автоответ: ${detail.replace(/\s+/g, ' ').trim()}`);
    if (address) this.suppress(address, 'auto-reply: the address is no longer used');
    this.deps.activity.add('leads', 'lead.dead_address', { name: lead.name }, id);
    return this.svc.get(id);
  }

  /** The lead said "no": closed, never offered again, the address stays blocked even if the sheet is imported once more. */
  optOut(id: number): Lead {
    const lead = this.svc.get(id);
    this.svc.update(id, { status: 'lost', nextFollowUpOn: null, notes: this.appendNote(lead, 'ответил «no»: больше не писать') });
    this.deps.db.prepare('UPDATE leads SET do_not_contact = 1 WHERE id = ?').run(id);
    const address = extractEmail(lead.contact);
    if (address) this.suppress(address, 'asked not to be contacted');
    this.deps.activity.add('leads', 'lead.opted_out', { name: lead.name }, id);
    return this.svc.get(id);
  }
}
