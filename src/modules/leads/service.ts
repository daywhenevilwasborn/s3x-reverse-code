import { toDayKey, type DayKey } from '@shared/dates';
import { canWriteFirst, type Language, type LeadChannel, type LeadStatus } from '@shared/domain';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { readOnlyView, type ReadOnlyDb } from '@main/db/readonly';
import { defined, hasTable, likePattern, placeholders, searchText } from '@main/db/util';
import { chooseTemplate, pickVariant, renderTemplate, TemplatesService } from '@modules/templates/api';
import { extractEmail, type EmailState } from '@shared/email';
import { checkEmail } from './email-check';
import { checkSite } from './site-check';
import { activityOf } from './signals';
import { parseDetail, STALE_DAYS, type ScreenState } from './screen';
import type { Outcomes, OutcomeRow, ScreenStats, SiteAnalysis, ComposeResult, LeadWork, Lead, LeadCreate, LeadPatch, LeadQuery, NextLeadResult, OutreachLogEntry, OutreachSnapshot, SendKindValue } from './contract';
import { LeadSiteWork } from './site-work';
import { LeadAddresses } from './addresses';
import { LeadImport } from './lead-import';
import { afterSend, afterStatusChange, evaluate, isFollowUpDue, nextFollowUpNumber, stateOf, type FollowUpPolicy, type OutreachState } from './followup';
import { mailRestsTill } from '@main/core/quiet-days';
import { canSend, contactableToday, outreachMeters, pickNextLead, type ChannelCounts, type ChannelLimits, type LeadCandidate } from './limits';

export interface LeadRow {
  id: number;
  name: string;
  channel: LeadChannel;
  url: string;
  contact: string;
  niche: string;
  city: string;
  language: Language;
  status: LeadStatus;
  notes: string;
  last_contact_at: string | null;
  last_contact_on: string | null;
  next_followup_on: string | null;
  followups_sent: number;
  cooldown_until: string | null;
  email_state: EmailState;
  email_checked_at: string | null;
  email_detail: string;
  do_not_contact: number;
  screen_state: ScreenState;
  screen_score: number;
  screen_checked_at: string | null;
  screen_detail: string;
  auto_reply_at?: string | null;
  alt_channel?: string;
  alt_contact?: string;
  alt_sent_at?: string | null;
  created_at: string;
  updated_at: string;
}

export const toLead = (r: LeadRow): Lead => ({
  id: r.id,
  name: r.name,
  channel: r.channel,
  url: r.url,
  contact: r.contact,
  niche: r.niche,
  city: r.city,
  language: r.language,
  status: r.status,
  notes: r.notes,
  lastContactAt: r.last_contact_at,
  lastContactOn: r.last_contact_on,
  nextFollowUpOn: r.next_followup_on,
  followUpsSent: r.followups_sent,
  cooldownUntil: r.cooldown_until,
  emailState: r.email_state,
  emailCheckedAt: r.email_checked_at,
  emailDetail: r.email_detail,
  doNotContact: r.do_not_contact === 1,
  screenState: r.screen_state,
  screenScore: r.screen_score,
  screenCheckedAt: r.screen_checked_at,
  checkAlive: parseDetail(r.screen_detail)?.checkAlive === true,
  signals: ((s) => (s && s.words >= 0 ? s : null))(parseDetail(r.screen_detail)?.signals),
  autoReplyAt: r.auto_reply_at ?? null,
  altChannel: r.alt_channel === 'facebook' || r.alt_channel === 'instagram' || r.alt_channel === 'email' ? r.alt_channel : '',
  altContact: r.alt_contact ?? '',
  altSentAt: r.alt_sent_at ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});



/** The line of the lead's notes that says what was found on its site ("finding: …"); fills the {finding} placeholder. */
export const findingOf = (notes: string): string => notes.match(/^\s*(?:finding|hook)\s*:\s*(.+)$/im)?.[1]?.trim() ?? '';

/* ---------- read helpers shared with the assistant tools (they only get a ReadOnlyDb) ---------- */

export function policyFrom(settings: AppContext['settings']): FollowUpPolicy {
  const o = settings.section('outreach');
  return { offsets: o.followUpOffsets, replyWindowDays: o.replyWindowDays, cooldownDays: o.cooldownDays };
}

export function readCandidates(db: ReadOnlyDb): LeadCandidate[] {
  return db
    .all<{ id: number; channel: LeadChannel; status: LeadStatus; followups_sent: number; last_contact_on: string | null; next_followup_on: string | null; cooldown_until: string | null; screen_score: number; screen_detail: string }>(
      "SELECT id, channel, status, followups_sent, last_contact_on, next_followup_on, cooldown_until, screen_score, CASE WHEN status = 'queued' THEN screen_detail ELSE '' END AS screen_detail FROM leads WHERE status IN ('queued', 'sent') AND do_not_contact = 0 AND email_state != 'bad' AND NOT (channel = 'email' AND email_state = 'blocked')",
    )
    .map((r) => ({
      id: r.id,
      channel: r.channel,
      status: r.status,
      followUpsSent: r.followups_sent,
      lastContactOn: r.last_contact_on,
      nextFollowUpOn: r.next_followup_on,
      cooldownUntil: r.cooldown_until,
      // a business that uses its site (traffic, ads, a shop) is written to before one whose site
      // nobody visits, whatever the size of the fault we found
      priority: r.screen_score + 2 * (r.screen_detail ? activityOf(parseDetail(r.screen_detail)?.signals).score : 0),
    }));
}

export function readSentOn(db: ReadOnlyDb, day: DayKey): ChannelCounts {
  const rows = db.all<{ channel: LeadChannel; n: number }>('SELECT channel, COUNT(*) AS n FROM outreach_log WHERE day = ? GROUP BY channel', [day]);
  return Object.fromEntries(rows.map((r) => [r.channel, r.n]));
}

export function snapshotOf(candidates: LeadCandidate[], sent: ChannelCounts, today: DayKey, limits: ChannelLimits, policy: FollowUpPolicy, mailRests: Date | null = null): OutreachSnapshot {
  return {
    meters: outreachMeters(limits, sent),
    followUpsDue: candidates.filter((c) => isFollowUpDue(c, today, policy)).length,
    queued: candidates.filter((c) => c.status === 'queued').length,
    // «40 лидов ждут контакта» stood in the title bar through the holidays while no letter could go (27.12)
    contactable: contactableToday(candidates, { today, limits: mailRests ? { ...limits, email: 0 } : limits, sentToday: sent, policy }),
    mailRestsTill: mailRests?.toISOString() ?? null,
  };
}

export type LeadsServiceDeps = Pick<AppContext, 'paths' | 'db' | 'clock' | 'settings' | 'activity' | 'http'> & Partial<Pick<AppContext, 'secrets' | 'health' | 'platform'>>;

interface LeadFields {
  name: string;
  channel: LeadChannel;
  url: string;
  contact: string;
  niche: string;
  city: string;
  language: Language;
  notes: string;
}

export class LeadsService {
  private readonly reader: ReadOnlyDb;
  private readonly templates: TemplatesService;
  /** The lead's own website: the site check, the pre-send recheck, SEO, signals, speed, the search for a site. */
  readonly site: LeadSiteWork;
  /** The leads' addresses: checks, spares, bounces, opt-outs, suppression. */
  readonly addresses: LeadAddresses;
  /** Importing a list of leads: the preview and the merge. */
  readonly importer: LeadImport;

  constructor(
    private readonly deps: LeadsServiceDeps,
    checker: typeof checkEmail = checkEmail,
    siteChecker: typeof checkSite = checkSite,
  ) {
    this.reader = readOnlyView(deps.db);
    this.templates = new TemplatesService(deps.db, deps.clock);
    this.addresses = new LeadAddresses(this, deps, checker);
    this.importer = new LeadImport(this, deps);
    this.site = new LeadSiteWork({ deps, get: (id) => this.get(id), update: (id, patch) => this.update(id, patch), today: () => this.today(), tracked: (job, run) => this.tracked(job, run) }, siteChecker);
  }

  private get db() {
    return this.deps.db;
  }

  /* ---------- what is being looked at right now (the tray shows it) ---------- */

  private readonly work = new Map<string, LeadWork>();
  /** called whenever the list of running looks or their progress changes */
  onWork: () => void = () => {};

  activity(): LeadWork[] {
    return [...this.work.values()];
  }

  private async tracked<T>(job: Omit<LeadWork, 'done'>, run: (step: () => void) => Promise<T>): Promise<T> {
    const entry: LeadWork = { ...job, done: 0 };
    this.work.set(job.key, entry);
    this.onWork();
    try {
      return await run(() => {
        entry.done += 1;
        this.onWork();
      });
    } finally {
      this.work.delete(job.key);
      this.onWork();
    }
  }

  /** The same as `analyzeSite`, but visible in the tray while the site is being opened (a site that does not answer can take up to a minute). */
  checkOne(id: number, force = false): Promise<SiteAnalysis> {
    const lead = this.get(id);
    return this.tracked({ key: `site:${id}`, kind: 'site', name: lead.name, total: 0 }, () => this.site.analyzeSite(id, force));
  }

  today(): DayKey {
    return toDayKey(this.deps.clock.now());
  }

  policy(): FollowUpPolicy {
    return policyFrom(this.deps.settings);
  }

  limits(): ChannelLimits {
    return this.deps.settings.section('outreach').limits;
  }

  list(query: LeadQuery): { items: Lead[]; total: number } {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.q) {
      where.push("search_text LIKE ? ESCAPE '\\'");
      params.push(likePattern(query.q));
    }
    if (query.statuses?.length) {
      where.push(`status IN (${placeholders(query.statuses.length)})`);
      params.push(...query.statuses);
    }
    if (query.channels?.length) {
      where.push(`channel IN (${placeholders(query.channels.length)})`);
      params.push(...query.channels);
    }
    if (query.dueOnly) {
      where.push("status = 'sent' AND next_followup_on IS NOT NULL AND next_followup_on <= ? AND followups_sent < ?");
      params.push(this.today(), this.policy().offsets.length);
    }
    if (query.screens?.length) {
      where.push(`screen_state IN (${placeholders(query.screens.length)})`);
      params.push(...query.screens);
    }
    const order = {
      updated: 'updated_at DESC, id DESC',
      created: 'id DESC',
      name: 'name COLLATE NOCASE ASC, id ASC',
      nextFollowUp: 'next_followup_on IS NULL, next_followup_on ASC, id ASC',
      reason: 'screen_score DESC, id ASC',
    }[query.sort];
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM leads ${whereSql}`).get(...params) as { n: number }).n;
    const rows = this.db.prepare(`SELECT * FROM leads ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, query.limit, query.offset) as LeadRow[];
    return { items: rows.map(toLead), total };
  }

  find(id: number): Lead | null {
    const row = this.db.prepare('SELECT * FROM leads WHERE id = ?').get(id) as LeadRow | undefined;
    return row ? toLead(row) : null;
  }

  get(id: number): Lead {
    const lead = this.find(id);
    if (!lead) throw new DeskError('NOT_FOUND', `lead #${id} not found`);
    return lead;
  }

  history(id: number): OutreachLogEntry[] {
    const rows = this.db.prepare('SELECT * FROM outreach_log WHERE lead_id = ? ORDER BY id DESC').all(id) as {
      id: number;
      lead_id: number | null;
      channel: LeadChannel;
      kind: 'initial' | 'followup';
      followup_number: number | null;
      template_id: number | null;
      variant_id: number | null;
      sent_at: string;
      day: string;
    }[];
    return rows.map((r) => ({
      id: r.id,
      leadId: r.lead_id,
      channel: r.channel,
      kind: r.kind,
      followUpNumber: r.followup_number,
      templateId: r.template_id,
      variantId: r.variant_id,
      sentAt: r.sent_at,
      day: r.day,
    }));
  }

  insert(fields: LeadFields, state: OutreachState, lastContactAt: string | null): number {
    const now = nowIso(this.deps.clock);
    const info = this.db
      .prepare(
        `INSERT INTO leads (name, channel, url, contact, niche, city, language, status, notes, last_contact_at, last_contact_on,
                            next_followup_on, followups_sent, cooldown_until, search_text, created_at, updated_at)
         VALUES (@name, @channel, @url, @contact, @niche, @city, @language, @status, @notes, @lastContactAt, @lastContactOn,
                 @nextFollowUpOn, @followUpsSent, @cooldownUntil, @searchText, @now, @now)`,
      )
      .run({
        ...fields,
        status: state.status,
        lastContactAt,
        lastContactOn: state.lastContactOn,
        nextFollowUpOn: state.nextFollowUpOn,
        followUpsSent: state.followUpsSent,
        cooldownUntil: state.cooldownUntil,
        searchText: searchText(fields.name, fields.url, fields.contact, fields.niche, fields.city, fields.notes),
        now,
      });
    return Number(info.lastInsertRowid);
  }

  create(input: LeadCreate): Lead {
    const fields: LeadFields = {
      name: input.name,
      channel: input.channel,
      url: input.url ?? '',
      contact: input.contact ?? '',
      niche: input.niche ?? '',
      city: input.city ?? '',
      language: input.language ?? 'pl',
      notes: input.notes ?? '',
    };
    const initial: OutreachState = { status: 'new', followUpsSent: 0, lastContactOn: null, nextFollowUpOn: null, cooldownUntil: null };
    let state = afterStatusChange(initial, input.status ?? 'new', this.today(), this.policy());
    if (input.nextFollowUpOn !== undefined) state = { ...state, nextFollowUpOn: input.nextFollowUpOn };
    const id = this.insert(fields, state, state.lastContactOn ? nowIso(this.deps.clock) : null);
    this.deps.activity.add('leads', 'lead.created', { name: fields.name }, id);
    return this.get(id);
  }

  update(id: number, rawPatch: LeadPatch): Lead {
    const current = this.get(id);
    const patch = defined(rawPatch);
    const next = { ...current, ...patch };
    let state = stateOf(current);
    if (patch.status && patch.status !== current.status) state = afterStatusChange(state, patch.status, this.today(), this.policy());
    if ('nextFollowUpOn' in patch) state = { ...state, nextFollowUpOn: patch.nextFollowUpOn ?? null };
    // another address means the old check says nothing
    if (patch.contact !== undefined && extractEmail(patch.contact) !== extractEmail(current.contact)) {
      this.db.prepare("UPDATE leads SET email_state = 'unknown', email_checked_at = NULL, email_detail = '' WHERE id = ?").run(id);
    }
    this.db
      .prepare(
        `UPDATE leads SET name = @name, channel = @channel, url = @url, contact = @contact, niche = @niche, city = @city,
           language = @language, notes = @notes, status = @status, last_contact_on = @lastContactOn,
           next_followup_on = @nextFollowUpOn, followups_sent = @followUpsSent, cooldown_until = @cooldownUntil,
           search_text = @searchText, updated_at = @now
         WHERE id = @id`,
      )
      .run({
        id,
        name: next.name,
        channel: next.channel,
        url: next.url,
        contact: next.contact,
        niche: next.niche,
        city: next.city,
        language: next.language,
        notes: next.notes,
        status: state.status,
        lastContactOn: state.lastContactOn,
        nextFollowUpOn: state.nextFollowUpOn,
        followUpsSent: state.followUpsSent,
        cooldownUntil: state.cooldownUntil,
        searchText: searchText(next.name, next.url, next.contact, next.niche, next.city, next.notes),
        now: nowIso(this.deps.clock),
      });
    if (state.status !== current.status) this.deps.activity.add('leads', 'lead.status', { name: next.name, status: state.status }, id);
    return this.get(id);
  }

  remove(id: number): void {
    const lead = this.get(id);
    this.db.prepare('DELETE FROM leads WHERE id = ?').run(id);
    this.deps.activity.add('leads', 'lead.deleted', { name: lead.name }, id);
  }

  /** Puts leads into the queue; leads in an active sequence or already won are left alone. */
  enqueue(ids: readonly number[]): number {
    let changed = 0;
    this.db.transaction(() => {
      for (const id of ids) {
        const lead = this.find(id);
        if (!lead || lead.emailState === 'bad' || lead.status === 'queued' || !canWriteFirst(lead)) continue;
        this.update(id, { status: 'queued' });
        changed += 1;
      }
    })();
    return changed;
  }

  sentOn(day: DayKey): ChannelCounts {
    return readSentOn(this.reader, day);
  }

  /** Applies time-based transitions (cool-down after the last follow-up). Idempotent. */
  maintain(today: DayKey = this.today()): number {
    const policy = this.policy();
    // no follow-ups = one letter per lead: a lead that did not answer stays «sent» (it is never written to again), the
    // cool-down to «paused» only existed to offer it a new first letter after a month
    if (policy.offsets.length === 0) return 0;
    const rows = this.db.prepare("SELECT * FROM leads WHERE status = 'sent' AND followups_sent >= ?").all(policy.offsets.length) as LeadRow[];
    let changed = 0;
    for (const row of rows) {
      const lead = toLead(row);
      const state = evaluate(stateOf(lead), today, policy);
      if (state.status === lead.status) continue;
      this.db
        .prepare('UPDATE leads SET status = ?, next_followup_on = ?, cooldown_until = ?, updated_at = ? WHERE id = ?')
        .run(state.status, state.nextFollowUpOn, state.cooldownUntil, nowIso(this.deps.clock), lead.id);
      this.deps.activity.add('leads', 'lead.cooled', { name: lead.name }, lead.id);
      changed += 1;
    }
    return changed;
  }

  snapshot(today: DayKey = this.today()): OutreachSnapshot {
    this.maintain(today);
    return snapshotOf(readCandidates(this.reader), this.sentOn(today), today, this.limits(), this.policy(), this.mailRests());
  }

  private mailRests(): Date | null {
    return mailRestsTill(this.deps.clock.now(), this.deps.settings.get().reverse.mechanics.holidays);
  }

  next(skip: readonly number[]): NextLeadResult {
    const today = this.today();
    this.maintain(today);
    const candidates = readCandidates(this.reader);
    const sent = this.sentOn(today);
    const policy = this.policy();
    const snap = snapshotOf(candidates, sent, today, this.limits(), policy, this.mailRests());
    const pick = pickNextLead(candidates, { today, limits: this.limits(), sentToday: sent, policy, skip });
    if (!pick.ok) return { ...snap, status: pick.reason, lead: null, compose: null, blockedChannels: pick.blockedChannels };
    return { ...snap, status: 'ok', lead: this.get(pick.leadId), compose: this.compose(pick.leadId, pick.kind), blockedChannels: [] };
  }

  compose(leadId: number, kind: SendKindValue, templateId?: number, variantId?: number): ComposeResult {
    const lead = this.get(leadId);
    const followUpNumber = kind === 'followup' ? nextFollowUpNumber(stateOf(lead), this.policy()) : null;
    const empty: ComposeResult = {
      leadId,
      kind,
      followUpNumber,
      templates: [],
      templateId: null,
      languageFallback: false,
      variants: [],
      variantId: null,
      subject: '',
      text: '',
      missing: [],
      unknown: [],
    };
    if (!hasTable(this.db, 'templates')) return empty; // the templates module is disabled
    const applicable = this.templates.candidates(kind).filter((t) => t.channel === null || t.channel === lead.channel);
    const templates = applicable.map(({ id, name, language, purpose, channel }) => ({ id, name, language, purpose, channel }));
    let chosen = templateId ? applicable.find((t) => t.id === templateId && t.variantCount > 0) : undefined;
    let languageFallback = chosen ? chosen.language !== lead.language : false;
    if (!chosen) {
      const choice = chooseTemplate(applicable, { purpose: kind, language: lead.language, channel: lead.channel });
      chosen = choice ? applicable.find((t) => t.id === choice.templateId) : undefined;
      languageFallback = choice?.languageFallback ?? false;
    }
    if (!chosen) return { ...empty, templates };

    const variants = this.templates.variants(chosen.id);
    const usage = new Map(
      (
        this.db.prepare('SELECT variant_id AS id, MAX(sent_at) AS last FROM outreach_log WHERE template_id = ? GROUP BY variant_id').all(chosen.id) as {
          id: number;
          last: string;
        }[]
      ).map((r) => [r.id, r.last]),
    );
    const previous = (this.db.prepare('SELECT variant_id AS id FROM outreach_log WHERE template_id = ? ORDER BY id DESC LIMIT 1').get(chosen.id) as
      | { id: number | null }
      | undefined)?.id ?? null;
    const chosenVariantId =
      variantId && variants.some((v) => v.id === variantId)
        ? variantId
        : pickVariant(
            variants.map((v) => ({ id: v.id, sort: v.sort, lastUsedAt: usage.get(v.id) ?? null })),
            previous,
          );
    const variant = variants.find((v) => v.id === chosenVariantId);
    const outreach = this.deps.settings.section('outreach');
    const rendered = renderTemplate(variant?.body ?? '', {
      name: lead.name,
      niche: lead.niche,
      city: lead.city,
      portfolio_url: outreach.portfolioUrl,
      finding: findingOf(lead.notes),
      footer: outreach.footer,
    });
    // an e-mail template starts with "Subject: …"; the subject goes to its own field
    const split = rendered.text.match(/^Subject:[ \t]*([^\r\n]+)\r?\n+/i);
    return {
      ...empty,
      templates,
      templateId: chosen.id,
      languageFallback,
      variants: variants.map((v) => ({ id: v.id, label: v.label })),
      variantId: variant?.id ?? null,
      subject: split ? split[1]!.trim() : '',
      text: split ? rendered.text.slice(split[0].length) : rendered.text,
      missing: rendered.missing,
      unknown: rendered.unknown,
    };
  }

  /** Records a message the user sent by hand; enforces the daily limit and schedules follow-ups. */
  markSent(leadId: number, kind: SendKindValue, templateId: number | null, variantId: number | null): Lead {
    const lead = this.get(leadId);
    if (lead.doNotContact) throw new DeskError('CONFLICT', 'this lead asked not to be contacted (or its address bounced)');
    const policy = this.policy();
    const state = stateOf(lead);
    const followUpNumber = kind === 'followup' ? nextFollowUpNumber(state, policy) : null;
    if (kind === 'followup' && followUpNumber === null) throw new DeskError('CONFLICT', 'no follow-up is scheduled for this lead');
    if (kind === 'initial' && !['new', 'queued', 'paused', 'lost'].includes(lead.status)) {
      throw new DeskError('CONFLICT', `lead is already ${lead.status}`);
    }
    if (kind === 'initial' && !canWriteFirst(lead)) {
      throw new DeskError('CONFLICT', `this lead was already written to on ${lead.lastContactOn}: one letter per lead`);
    }
    const today = this.today();
    if (!canSend(lead.channel, this.limits(), this.sentOn(today))) {
      throw new DeskError('LIMIT', `daily limit for ${lead.channel} reached`);
    }
    const next = afterSend(state, kind, today, policy);
    const now = nowIso(this.deps.clock);
    this.db.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO outreach_log (lead_id, channel, kind, followup_number, template_id, variant_id, sent_at, day) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(lead.id, lead.channel, kind, followUpNumber, templateId, variantId, now, today);
      this.db
        .prepare(
          `UPDATE leads SET status = ?, followups_sent = ?, last_contact_at = ?, last_contact_on = ?, next_followup_on = ?,
             cooldown_until = ?, updated_at = ? WHERE id = ?`,
        )
        .run(next.status, next.followUpsSent, now, next.lastContactOn, next.nextFollowUpOn, next.cooldownUntil, now, lead.id);
    })();
    if (kind === 'initial') this.deps.activity.add('leads', 'lead.sent', { name: lead.name, channel: lead.channel }, lead.id);
    else this.deps.activity.add('leads', 'lead.followup', { name: lead.name, channel: lead.channel, n: followUpNumber }, lead.id);
    return this.get(lead.id);
  }

  private appendNote(lead: Lead, line: string): string {
    return `${lead.notes ? `${lead.notes}\n` : ''}[${this.today()}] ${line}`.slice(0, 5000);
  }

  /**
   * Our letter got an automatic reply. Nobody read it, so the lead is not «replied» and not closed: it stays «sent»
   * (follow-ups as before) and keeps the other channel the auto-reply named, unless that channel is already a lead
   * of its own (then we would write to the same business twice).
   */
  autoReply(id: number, input: { snippet: string; second: { channel: 'facebook' | 'instagram' | 'email'; value: string } | null; phones: string[]; links?: string[] }): { lead: Lead; second: Lead['altChannel']; duplicateOf: number | null } {
    const lead = this.get(id);
    const now = nowIso(this.deps.clock);
    const day = this.today();
    let second = input.second;
    let duplicateOf: number | null = null;
    // the page itself, without scheme, www/m. and query: facebook.com/morfeyscake matches any spelling of it
    const bare = second ? second.value.toLowerCase().replace(/^https?:\/\/(?:www\.|m\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '') : '';
    // a bare domain ("facebook.com") would match every lead with a Facebook page
    if (second && /[/@]/.test(bare)) {
      const other = this.db
        .prepare("SELECT id FROM leads WHERE id != ? AND (lower(url) LIKE ? OR lower(contact) LIKE ?) ORDER BY id LIMIT 1")
        .get(id, `%${bare}%`, `%${bare}%`) as { id: number } | undefined;
      if (other) {
        duplicateOf = other.id;
        second = null;
      }
    }
    // the whole auto-reply is kept (not a 220-character snippet): the link we need is often at its very end
    const lines = [`автоответ [${day}]: ${input.snippet.replace(/\s+/g, ' ').trim().slice(0, 1500)}`];
    if (input.links && input.links.length > 0) lines.push(`ссылки из автоответа: ${input.links.join('  ')}`);
    if (input.second && duplicateOf) lines.push(`второй канал ${input.second.channel} уже есть отдельным лидом #${duplicateOf}`);
    else if (second) lines.push(`второй канал: ${second.channel} ${second.value}`);
    if (input.phones.length > 0) lines.push(`телефон из автоответа: ${input.phones.join(', ')}`);
    const notes = [lead.notes, ...lines].filter(Boolean).join('\n');
    this.db
      .prepare('UPDATE leads SET auto_reply_at = ?, alt_channel = ?, alt_contact = ?, notes = ?, updated_at = ? WHERE id = ?')
      .run(now, second && !lead.altSentAt ? second.channel : lead.altChannel, second && !lead.altSentAt ? second.value : lead.altContact, notes.slice(0, 5000), now, id);
    this.deps.activity.add('leads', 'lead.auto_reply', { name: lead.name, second: second?.channel ?? '' }, id);
    return { lead: this.get(id), second: second?.channel ?? '', duplicateOf };
  }

  /** The second-channel message went out by hand: logged like any other send, so the channel's daily limit holds. */
  secondSent(id: number): Lead {
    const lead = this.get(id);
    if (lead.doNotContact) throw new DeskError('CONFLICT', 'this lead asked not to be contacted (or its address bounced)');
    if (!lead.altChannel) throw new DeskError('CONFLICT', 'this lead has no second channel');
    if (lead.altSentAt) throw new DeskError('CONFLICT', 'the second-channel message was already sent');
    const today = this.today();
    if (!canSend(lead.altChannel, this.limits(), this.sentOn(today))) throw new DeskError('LIMIT', `daily limit for ${lead.altChannel} reached`);
    const now = nowIso(this.deps.clock);
    this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO outreach_log (lead_id, channel, kind, followup_number, template_id, variant_id, sent_at, day) VALUES (?, ?, ?, NULL, NULL, NULL, ?, ?)')
        .run(id, lead.altChannel, 'followup', now, today);
      this.db.prepare('UPDATE leads SET alt_sent_at = ?, last_contact_at = ?, last_contact_on = ?, notes = ?, updated_at = ? WHERE id = ?').run(now, now, today, this.appendNote(lead, `написали во второй канал (${lead.altChannel})`), now, id);
    })();
    this.deps.activity.add('leads', 'lead.second_sent', { name: lead.name, channel: lead.altChannel }, id);
    return this.get(id);
  }

  /** How many leads each town has and how far we got with them (the map of «Разведка» draws a town as one mark). */
  byCity(): { city: string; total: number; waiting: number; written: number; replied: number }[] {
    return this.db
      .prepare(
        `SELECT city, COUNT(*) AS total, SUM(status IN ('new', 'queued')) AS waiting, SUM(last_contact_at IS NOT NULL) AS written, SUM(status IN ('replied', 'call', 'won')) AS replied
         FROM leads WHERE city <> '' GROUP BY city ORDER BY total DESC`,
      )
      .all() as { city: string; total: number; waiting: number; written: number; replied: number }[];
  }

  screenStats(): ScreenStats {
    const counts: ScreenStats['counts'] = { pending: 0, strong: 0, weak: 0, nosite: 0, gone: 0, error: 0 };
    const rows = this.db
      .prepare("SELECT screen_state AS state, COUNT(*) AS n FROM leads WHERE status IN ('new', 'queued') AND do_not_contact = 0 GROUP BY screen_state")
      .all() as { state: ScreenState; n: number }[];
    for (const r of rows) counts[r.state] = r.n;
    const checkAlive = (this.db.prepare(`SELECT COUNT(*) AS n FROM leads WHERE status IN ('new', 'queued') AND screen_state = 'strong' AND screen_detail LIKE '%"checkAlive":true%'`).get() as { n: number }).n;
    return { counts, checkAlive, active: Object.values(counts).reduce((a, b) => a + b, 0) };
  }

  /** Who was written to and who answered, split by niche, city, channel, template and the strength of the reason (what the screening said when it was written). */
  outcomes(): Outcomes {
    const rows = this.db
      .prepare(
        `SELECT l.niche AS niche, l.city AS city, l.channel AS channel, l.screen_score AS score, l.status AS status,
                (SELECT t.name FROM outreach_log o JOIN templates t ON t.id = o.template_id WHERE o.lead_id = l.id AND o.kind = 'initial' ORDER BY o.id LIMIT 1) AS template
         FROM leads l WHERE EXISTS (SELECT 1 FROM outreach_log o WHERE o.lead_id = l.id AND o.kind = 'initial')`,
      )
      .all() as { niche: string; city: string; channel: string; score: number; status: LeadStatus; template: string | null }[];
    const table = (keyOf: (r: (typeof rows)[number]) => string): OutcomeRow[] => {
      const map = new Map<string, OutcomeRow>();
      for (const r of rows) {
        const key = keyOf(r) || '—';
        const row = map.get(key) ?? { key, sent: 0, answered: 0 };
        row.sent += 1;
        if (['replied', 'call', 'won'].includes(r.status)) row.answered += 1;
        map.set(key, row);
      }
      return [...map.values()].sort((a, b) => b.sent - a.sent || a.key.localeCompare(b.key));
    };
    const since = new Date(this.deps.clock.now().getTime() - 13 * 86_400_000);
    const days: Record<string, number> = Object.fromEntries((this.db.prepare('SELECT day, COUNT(*) AS n FROM outreach_log WHERE day >= ? GROUP BY day').all(toDayKey(since)) as { day: string; n: number }[]).map((r) => [r.day, r.n]));
    const perDay = Array.from({ length: 14 }, (_, i) => {
      const day = toDayKey(new Date(since.getTime() + i * 86_400_000));
      return { day, sent: days[day] ?? 0 };
    });
    return {
      totals: table(() => 'all')[0] ?? { key: 'all', sent: 0, answered: 0 },
      byNiche: table((r) => r.niche),
      byCity: table((r) => r.city),
      byChannel: table((r) => r.channel),
      byTemplate: table((r) => r.template ?? ''),
      byReason: table((r) => (r.score >= 6 ? 'сильная (6+)' : r.score >= 4 ? 'сильная (4–5)' : r.score > 0 ? 'слабая' : 'не проверялась / нет сайта')),
      perDay,
    };
  }

  /** The lead's site is looked at again when the last look is old (things change, businesses close); a lead whose reason is gone goes back to the shelf. */
  async freshen(id: number): Promise<Lead> {
    const lead = this.get(id);
    if (lead.status !== 'queued' || !this.site.hasOwnSite(lead)) return lead;
    const stale = !lead.screenCheckedAt || this.deps.clock.now().getTime() - new Date(lead.screenCheckedAt).getTime() > STALE_DAYS * 86_400_000;
    if (!stale) return lead;
    try {
      await this.site.analyzeSite(id);
    } catch {
      return this.get(id);
    }
    const after = this.get(id);
    return after.status === 'queued' && after.screenState !== 'strong' ? this.update(id, { status: 'new' }) : after;
  }

  /** "Next lead" with the look repeated for a stale one first; a lead that no longer has a reason is skipped. */
  async nextFresh(skip: readonly number[]): Promise<NextLeadResult> {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const result = this.next(skip);
      if (!result.lead || result.lead.status !== 'queued') return result;
      const fresh = await this.freshen(result.lead.id);
      if (fresh.status === 'queued') return this.next(skip);
    }
    return this.next(skip);
  }
}
