import { toDayKey, type DayKey } from '@shared/dates';
import { canWriteFirst, type Language, type LeadChannel, type LeadStatus } from '@shared/domain';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { readOnlyView, type ReadOnlyDb } from '@main/db/readonly';
import { defined, hasTable, likePattern, placeholders, searchText } from '@main/db/util';
import { searchSite } from '@modules/finder/service';
import { TemplatesService } from '@modules/templates/service';
import { chooseTemplate, pickVariant, renderTemplate } from '@modules/templates/render';
import { extractEmail, parseBounce, SENDER_SIDE, type BounceReason, type EmailState } from '@shared/email';
import { contactPages, mailsOnPage, mailTier, rankMails, spareLine, sparesOf, SPARE_PREFIX } from '@shared/site-mail';
import { checkEmail } from './email-check';
import { checkSite, type SiteReport, findingFor, isSlow, readSignals, type SiteSpeed } from './site-check';
import { activityLine, activityOf, shopifyProducts, signalsLine, sitemapFreshness, type SiteSignals } from './signals';
import { runSeoAudit, type SeoReport } from './seo-audit';
import { claimsOf, judge, type PresendVerdict } from './presend';
import { parseDetail, screenOf, STALE_DAYS, type ScreenState } from './screen';
import type { BounceResult, Outcomes, OutcomeRow, ScreenStats, SiteAnalysis, ComposeResult, LeadWork, ImportPreview, ImportReport, Lead, LeadCreate, LeadPatch, LeadQuery, NextLeadResult, OutreachLogEntry, OutreachSnapshot, SendKindValue, VerifyQueueResult } from './contract';
import { leadIdentity, type LeadImportRow, type ParsedLeads } from './csv';
import { afterSend, afterStatusChange, evaluate, isFollowUpDue, nextFollowUpNumber, type FollowUpPolicy, type OutreachState } from './followup';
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

/** Re-import only moves a lead forward; paused/lost are decisions made by hand and are never overwritten. */
const STATUS_RANK: Record<LeadStatus, number> = { new: 0, queued: 1, sent: 2, replied: 3, call: 4, won: 5, paused: 9, lost: 9 };

const stateOf = (l: Lead): OutreachState => ({
  status: l.status,
  followUpsSent: l.followUpsSent,
  lastContactOn: l.lastContactOn,
  nextFollowUpOn: l.nextFollowUpOn,
  cooldownUntil: l.cooldownUntil,
});

/** The line of the lead's notes that says what was found on its site ("finding: …"); fills the {finding} placeholder. */
export const findingOf = (notes: string): string => notes.match(/^\s*(?:finding|hook)\s*:\s*(.+)$/im)?.[1]?.trim() ?? '';

const BOUNCE_NOTE: Record<BounceReason, string> = {
  no_user: 'письмо вернулось: такого ящика нет, адрес больше не используем',
  spam_filter: 'письмо вернулось: спам-фильтр их почты отклонил письмо (ящик есть); писать другим каналом',
  mailbox_full: 'письмо вернулось: ящик переполнен, попробовать позже',
  other: 'письмо вернулось (причина не определена)',
};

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
      // 01.12 (Lelouch): a business that uses its site (traffic, ads, a shop) is written to before one whose site
      // nobody visits, whatever the size of the fault we found
      priority: r.screen_score + 2 * (r.screen_detail ? activityOf(parseDetail(r.screen_detail)?.signals).score : 0),
    }));
}

export function readSentOn(db: ReadOnlyDb, day: DayKey): ChannelCounts {
  const rows = db.all<{ channel: LeadChannel; n: number }>('SELECT channel, COUNT(*) AS n FROM outreach_log WHERE day = ? GROUP BY channel', [day]);
  return Object.fromEntries(rows.map((r) => [r.channel, r.n]));
}

export function snapshotOf(candidates: LeadCandidate[], sent: ChannelCounts, today: DayKey, limits: ChannelLimits, policy: FollowUpPolicy): OutreachSnapshot {
  return {
    meters: outreachMeters(limits, sent),
    followUpsDue: candidates.filter((c) => isFollowUpDue(c, today, policy)).length,
    queued: candidates.filter((c) => c.status === 'queued').length,
    contactable: contactableToday(candidates, { today, limits, sentToday: sent, policy }),
  };
}

/** The human part of a Google API error body ({ error: { message } }), short. */
function googleMessage(body: string): string {
  try {
    const m = (JSON.parse(body) as { error?: { message?: string } }).error?.message;
    if (m) return m.slice(0, 140);
  } catch {
    // not JSON
  }
  return body.replace(/\s+/g, ' ').slice(0, 140);
}

type Deps = Pick<AppContext, 'db' | 'clock' | 'settings' | 'activity' | 'http'> & Partial<Pick<AppContext, 'secrets' | 'health'>>;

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

  constructor(
    private readonly deps: Deps,
    private readonly checker: typeof checkEmail = checkEmail,
    private readonly siteChecker: typeof checkSite = checkSite,
  ) {
    this.reader = readOnlyView(deps.db);
    this.templates = new TemplatesService(deps.db, deps.clock);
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
    return this.tracked({ key: `site:${id}`, kind: 'site', name: lead.name, total: 0 }, () => this.analyzeSite(id, force));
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

  private insert(fields: LeadFields, state: OutreachState, lastContactAt: string | null): number {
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
    return snapshotOf(readCandidates(this.reader), this.sentOn(today), today, this.limits(), this.policy());
  }

  next(skip: readonly number[]): NextLeadResult {
    const today = this.today();
    this.maintain(today);
    const candidates = readCandidates(this.reader);
    const sent = this.sentOn(today);
    const policy = this.policy();
    const snap = snapshotOf(candidates, sent, today, this.limits(), policy);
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

  /* ---------- address checks, bounces, opt-outs ---------- */

  private setEmailState(id: number, state: EmailState, detail: string): void {
    const now = nowIso(this.deps.clock);
    this.db.prepare('UPDATE leads SET email_state = ?, email_checked_at = ?, email_detail = ?, updated_at = ? WHERE id = ?').run(state, now, detail.slice(0, 200), now, id);
  }

  private appendNote(lead: Lead, line: string): string {
    return `${lead.notes ? `${lead.notes}\n` : ''}[${this.today()}] ${line}`.slice(0, 5000);
  }

  suppress(email: string, reason: string): void {
    this.db.prepare('INSERT OR IGNORE INTO suppressions (email, reason, added_on) VALUES (?, ?, ?)').run(email.toLowerCase(), reason, this.today());
  }

  isSuppressed(contact: string): boolean {
    const email = extractEmail(contact);
    return email !== null && this.db.prepare('SELECT 1 FROM suppressions WHERE email = ?').get(email) !== undefined;
  }

  /** The lead whose contact holds this address (several leads can share a domain, the full address must match). */
  findByAddress(address: string): Lead | null {
    const wanted = address.toLowerCase();
    const rows = this.db.prepare("SELECT id FROM leads WHERE search_text LIKE ? ESCAPE '\\' ORDER BY updated_at DESC").all(likePattern(wanted)) as { id: number }[];
    for (const { id } of rows) {
      const lead = this.get(id);
      if (extractEmail(lead.contact) === wanted) return lead;
    }
    return null;
  }

  async verifyEmail(id: number): Promise<Lead> {
    const lead = this.get(id);
    const address = extractEmail(lead.contact);
    if (!address) throw new DeskError('VALIDATION', 'this lead has no e-mail address in its contact');
    const o = this.deps.settings.section('outreach');
    const helo = o.heloHost || o.senderEmail.split('@')[1] || 'localhost';
    const result = await this.checker(address, o.senderEmail || `postmaster@${helo}`, helo);
    this.setEmailState(id, result.state, result.detail);
    this.deps.activity.add('leads', 'lead.email_checked', { name: lead.name, state: result.state }, id);
    return this.get(id);
  }

  /** Checks the queued e-mail leads whose address has not been looked at yet (a few at a time; each check is a network round trip). */
  async verifyQueue(limit = 15): Promise<VerifyQueueResult> {
    // a refusal about our own network was once read as «the address is blocked» (5.7.25, RBL): it says nothing about theirs
    const wrong = this.db.prepare("SELECT id, email_detail FROM leads WHERE email_state = 'blocked' AND email_detail NOT LIKE 'spam_filter:%'").all() as { id: number; email_detail: string }[];
    for (const r of wrong) if (SENDER_SIDE.test(r.email_detail)) this.db.prepare("UPDATE leads SET email_state = 'unknown', email_detail = ? WHERE id = ?").run(`the server refused this network: ${r.email_detail}`.slice(0, 200), r.id);
    const rows = this.db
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

  /* ---------- which address (14.12) ---------- */

  /** The addresses the lead's own site shows now (home page and up to two contact pages), best first; [] when it cannot be read. */
  async siteMails(url: string): Promise<string[]> {
    const read = async (u: string): Promise<{ html: string; final: string } | null> => {
      try {
        const res = await this.deps.http(u, {
          headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' },
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) return null;
        return { html: (await res.text()).slice(0, 600_000), final: res.url || u };
      } catch {
        return null;
      }
    };
    const start = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    const home = (await read(start)) ?? (start.startsWith('https://') ? await read(start.replace(/^https:/, 'http:')) : null);
    if (!home) return [];
    let found = mailsOnPage(home.html);
    for (const u of contactPages(home.html, home.final)) {
      const page = await read(u);
      if (page) found = [...found, ...mailsOnPage(page.html)];
    }
    return rankMails(found, home.final);
  }

  /** The other addresses to try for this lead: the ones the finder kept, else the ones its site shows now (read once, kept). */
  private async sparesFor(lead: Lead): Promise<string[]> {
    const current = extractEmail(lead.contact);
    let spares = sparesOf(lead.notes);
    if (spares === null) {
      if (!this.hasOwnSite(lead)) return [];
      const site = await this.siteMails(lead.url);
      spares = site.filter((m) => m !== current);
      const fresh = this.get(lead.id);
      const kept = fresh.notes.split('\n').filter((l) => !l.startsWith(SPARE_PREFIX));
      this.db.prepare('UPDATE leads SET notes = ? WHERE id = ?').run([...kept, spareLine(spares) || `${SPARE_PREFIX} —`].join('\n').slice(0, 5000), lead.id);
    }
    const suppressed = (m: string) => this.db.prepare('SELECT 1 FROM suppressions WHERE email = ?').get(m) !== undefined;
    return spares.filter((m) => m !== current && !suppressed(m));
  }

  /** The lead's e-mail is now `next`: the old one is written down with the reason, the new one is not checked yet. */
  private switchAddress(lead: Lead, next: string, why: string): Lead {
    const old = extractEmail(lead.contact);
    const contact = old ? lead.contact.replace(new RegExp(old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), next) : `${next}  ${lead.contact}`.trim();
    const spares = (sparesOf(lead.notes) ?? []).filter((m) => m !== next && m !== old);
    const kept = lead.notes.split('\n').filter((l) => !l.startsWith(SPARE_PREFIX));
    const notes = [...kept, `[${this.today()}] адрес заменён: ${old ?? '—'} → ${next} (${why})`, spareLine(spares) || `${SPARE_PREFIX} —`].join('\n').slice(0, 5000);
    const now = nowIso(this.deps.clock);
    this.db
      .prepare("UPDATE leads SET contact = ?, search_text = ?, notes = ?, email_state = 'unknown', email_checked_at = NULL, email_detail = '', updated_at = ? WHERE id = ?")
      .run(contact, searchText(lead.name, lead.url, contact, lead.niche, lead.city, notes), notes, now, lead.id);
    this.deps.activity.add('leads', 'lead.address_switched', { name: lead.name, from: old ?? '', to: next }, lead.id);
    return this.get(lead.id);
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
   * The last look at the address before the first letter goes (14.12). An address never checked is checked now; a dead one
   * gives way to the site's next live address; a technical box (webmaster@, postmaster@) gives way to one a person reads.
   * `ok: false` = no address of this business takes mail: the letter does not go.
   */
  async confirmAddress(id: number): Promise<{ ok: boolean; address: string | null; switched: string | null; reason: string }> {
    let lead = this.get(id);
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
    const lead = this.get(id);
    const dead = extractEmail(lead.contact);
    const spare = await this.nextLiveSpare(lead);
    if (!spare) return null;
    if (dead) this.suppress(dead, why.slice(0, 80));
    this.switchAddress(lead, spare, why);
    // the do-not-contact mark of a bounce was about the dead box, not the business: the dead box stays suppressed
    this.db.prepare("UPDATE leads SET do_not_contact = 0, status = 'paused', next_followup_on = NULL WHERE id = ? AND status NOT IN ('replied', 'call', 'won', 'lost')").run(id);
    return spare;
  }

  /**
   * A message came back. A dead mailbox pauses the lead for good and puts the address on the do-not-contact list;
   * a spam filter or a full mailbox only pauses it (the address is fine, the way in is not).
   */
  bounce(input: { text?: string | undefined; leadId?: number | undefined; reason?: BounceReason | undefined }): BounceResult {
    const parsed = input.text ? parseBounce(input.text) : { reason: 'other' as BounceReason, address: null };
    const reason = input.reason ?? parsed.reason;
    const lead = input.leadId ? this.find(input.leadId) : parsed.address ? this.findByAddress(parsed.address) : null;
    if (!lead) throw new DeskError('NOT_FOUND', parsed.address ? `no lead has the address ${parsed.address}` : 'lead not found');
    const address = parsed.address ?? extractEmail(lead.contact);
    this.update(lead.id, { status: 'paused', nextFollowUpOn: null, notes: this.appendNote(lead, BOUNCE_NOTE[reason]) });
    const state: EmailState = reason === 'no_user' ? 'bad' : reason === 'mailbox_full' ? 'risky' : 'blocked';
    this.setEmailState(lead.id, state, address ? `${reason}: ${address}` : reason);
    if (reason === 'no_user') {
      this.db.prepare('UPDATE leads SET do_not_contact = 1 WHERE id = ?').run(lead.id);
      if (address) this.suppress(address, 'bounce: no such mailbox');
    }
    this.deps.activity.add('leads', 'lead.bounced', { name: lead.name, reason }, lead.id);
    return { lead: this.get(lead.id), reason, address };
  }

  /** An auto-reply said the address itself is dead («no longer valid»): nothing goes there again; the business is not closed. */
  deadAddress(id: number, detail: string): Lead {
    const lead = this.get(id);
    const address = extractEmail(lead.contact);
    this.setEmailState(id, 'bad', `автоответ: ${detail.replace(/\s+/g, ' ').trim()}`);
    if (address) this.suppress(address, 'auto-reply: the address is no longer used');
    this.deps.activity.add('leads', 'lead.dead_address', { name: lead.name }, id);
    return this.get(id);
  }

  /** The lead said "no": closed, never offered again, the address stays blocked even if the sheet is imported once more. */
  optOut(id: number): Lead {
    const lead = this.get(id);
    this.update(id, { status: 'lost', nextFollowUpOn: null, notes: this.appendNote(lead, 'ответил «no»: больше не писать') });
    this.db.prepare('UPDATE leads SET do_not_contact = 1 WHERE id = ?').run(id);
    const address = extractEmail(lead.contact);
    if (address) this.suppress(address, 'asked not to be contacted');
    this.deps.activity.add('leads', 'lead.opted_out', { name: lead.name }, id);
    return this.get(id);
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

  /* ---------- the lead's own website ---------- */

  // social profiles and link-in-bio cards are not a site of the business: nothing there to fix (05.11: a dot.cards card got a
  // «speed up your site» letter)
  private static readonly SOCIAL = /\b(?:instagram|facebook|tiktok|linktr|linktree|yelp)\.|\b(?:dot\.cards|beacons\.ai|lnk\.bio|bio\.link|linkin\.bio|taplink\.(?:cc|at|ws)|campsite\.bio|solo\.to|msha\.ke|hoo\.be|linkr\.bio|direct\.me|snipfeed\.co)\b/i;

  hasOwnSite(lead: Lead): boolean {
    return lead.url.trim() !== '' && !LeadsService.SOCIAL.test(lead.url);
  }

  async analyzeSite(id: number, force = false): Promise<SiteAnalysis> {
    const lead = this.get(id);
    if (!this.hasOwnSite(lead)) throw new DeskError('VALIDATION', 'this lead has no website of its own to look at');
    const report = await this.siteChecker(lead.url, undefined, lead.name);
    // the speed is measured by a separate, slower look (speedBatch): a fresh check of the page keeps what it found
    const before = parseDetail((this.db.prepare('SELECT screen_detail FROM leads WHERE id = ?').get(id) as { screen_detail: string } | undefined)?.screen_detail ?? '');
    if (before?.speed) {
      report.speed = before.speed;
      const alive = !report.problems.some((p) => ['unreachable', 'parked', 'blocked', 'closed'].includes(p));
      if (alive && isSlow(before.speed) && !report.problems.includes('slow')) {
        report.problems = [...report.problems, 'slow'];
        report.finding = findingFor(report.problems, report.builder, report.year, report.speed);
      }
    }
    const lines = lead.notes.split('\n');
    const auto = lines.some((l) => /^site-check\b/i.test(l));
    const manualFinding = !auto && lines.some((l) => /^\s*finding\s*:/i.test(l));
    const kept = lines.filter((l) => !/^site-check\b/i.test(l) && !/^страна сайта:/.test(l) && !/^сигналы:/.test(l) && !(auto && /^\s*finding\s*:/i.test(l)) && !(force && /^\s*finding\s*:/i.test(l)));
    const add = [`site-check [${this.today()}]: ${report.problems.length ? report.problems.join(', ') : 'no problems found'}${report.evidence ? ` (${report.evidence})` : ''}`];
    if (report.nameSeen === false) add.push('внимание: на странице нет названия этого бизнеса, адрес может быть уже чужим');
    if (report.finding && (!manualFinding || force)) add.push(`finding: ${report.finding}`);
    if (report.seen) for (const [k, v] of Object.entries(report.seen)) add.push(`site-check видно ${k}: ${v}`);
    // the country the site itself shows: the letter guards read this line (a US mailbox never writes outside the USA)
    if (report.country) add.push(`страна сайта: ${report.country} (${report.countryWhy ?? ''})`);
    // the buying signals (ads, AI readiness, who made the site): the writers and the office read them from the notes
    const signalNote = report.signals ? signalsLine(report.signals) : '';
    if (signalNote) add.push(signalNote);
    const notes = [...kept.filter((l) => l.trim() !== ''), ...add].join('\n').slice(0, 5000);
    this.update(id, { notes });
    this.recordScreen(id, report);
    this.deps.activity.add('leads', 'lead.site_checked', { name: lead.name, problems: report.problems.length }, id);
    return {
      lead: this.get(id),
      problems: report.problems,
      finding: report.finding,
      builder: report.builder,
      year: report.year,
      ...(report.evidence ? { evidence: report.evidence } : {}),
      ...(report.seen ? { seen: report.seen } : {}),
      ...(report.country ? { country: report.country, countryWhy: report.countryWhy ?? '' } : {}),
    };
  }

  /**
   * The last look before a letter to this lead goes (see presend.ts): the site is read again and the letter's facts are
   * checked against it, the speed is measured again when the letter quotes it. A network error counts as «could not
   * confirm», so the letter waits for a human instead of going out on a guess. The result is written to the lead's notes.
   */
  async recheckBeforeSend(id: number, body: string): Promise<PresendVerdict> {
    const lead = this.get(id);
    if (!this.hasOwnSite(lead)) return { ok: true, reason: '', checked: 'своего сайта нет, проверять нечего' };
    let verdict: PresendVerdict;
    try {
      const report = await this.siteChecker(lead.url, undefined, lead.name);
      const speed = claimsOf(body).includes('slow') && !report.problems.some((p) => ['unreachable', 'parked', 'blocked', 'hijacked'].includes(p)) ? await this.measureSpeed(lead.url) : undefined;
      verdict = judge(body, report, speed);
    } catch (error) {
      verdict = { ok: false, reason: `сайт не удалось перепроверить (${String(error instanceof Error ? error.message : error).slice(0, 80)})`, checked: 'ошибка проверки' };
    }
    const kept = lead.notes.split('\n').filter((l) => !/^presend\b/i.test(l) && l.trim() !== '');
    this.update(id, { notes: [...kept, `presend [${this.today()}]: ${verdict.ok ? verdict.checked : `НЕ ОТПРАВЛЕНО: ${verdict.reason}`}`].join('\n').slice(0, 5000) });
    return verdict;
  }

  /** One fresh PageSpeed look (phone); undefined when it cannot be had now (no key, quota, Google down). */
  private async measureSpeed(rawUrl: string): Promise<SiteSpeed | undefined> {
    const key = this.deps.secrets?.get('pagespeed.key');
    if (!key) return undefined;
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    try {
      const res = await this.deps.http(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=mobile&category=performance&key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(90_000) });
      if (!res.ok) return undefined;
      const j = (await res.json()) as { lighthouseResult?: { categories?: { performance?: { score?: number | null } }; audits?: Record<string, { numericValue?: number }> } };
      const score = j.lighthouseResult?.categories?.performance?.score;
      const lcp = j.lighthouseResult?.audits?.['largest-contentful-paint']?.numericValue;
      return typeof score === 'number' && typeof lcp === 'number' ? { score: Math.round(score * 100), lcp: Math.round(lcp / 100) / 10 } : undefined;
    } catch {
      return undefined;
    }
  }

  /** An agent's Instagram/Facebook draft for this lead (one at a time); «Следующий лид» starts from it. */
  saveDmDraft(id: number, text: string): void {
    const lead = this.get(id);
    const kept = lead.notes.split('\n').filter((l) => !/^dm-draft\b/i.test(l) && l.trim() !== '');
    this.update(id, { notes: [...kept, `dm-draft [${this.today()}]: ${text.replace(/\s+/g, ' ').trim()}`].join('\n').slice(0, 5000) });
  }

  /**
   * claude-seo looks at the lead's site (page checks + AI readiness, ~10 s): the report is kept, and the notes get one
   * short «seo-аудит» line with the top findings, where the letter writers and the office read it.
   */
  async seoAudit(id: number, run: (url: string, at: string) => Promise<SeoReport> = (u, at) => runSeoAudit(u, at)): Promise<SeoReport> {
    const lead = this.get(id);
    if (!this.hasOwnSite(lead)) throw new DeskError('VALIDATION', 'у этого лида нет своего сайта для аудита');
    let report: SeoReport;
    try {
      report = await run(lead.url, nowIso(this.deps.clock));
    } catch (e) {
      throw new DeskError('UNAVAILABLE', String(e instanceof Error ? e.message : e).slice(0, 200));
    }
    this.db.prepare('INSERT INTO seo_reports (lead_id, url, at, report) VALUES (?, ?, ?, ?)').run(id, report.url, report.at, JSON.stringify(report));
    const top = [...report.agent, ...report.page].slice(0, 3).map((f) => f.text.replace(/\s+/g, ' ').slice(0, 90));
    const line = `seo-аудит [${this.today()}]: на странице замечаний ${report.page.length}, для ИИ ${report.agent.length}${top.length ? ` (${top.join('; ')})` : ''}`;
    // startsWith, not /\b/: a word boundary never falls after a Cyrillic letter, and the old line stayed
    const notes = [...lead.notes.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('seo-аудит')), line].join('\n').slice(0, 5000);
    this.update(id, { notes });
    this.deps.activity.add('leads', 'lead.seo_audit', { name: lead.name, page: report.page.length, agent: report.agent.length }, id);
    return report;
  }

  /** The lead's latest claude-seo report. */
  seoReport(id: number): SeoReport | null {
    const row = this.db.prepare('SELECT report FROM seo_reports WHERE lead_id = ? ORDER BY at DESC, id DESC LIMIT 1').get(id) as { report: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.report) as SeoReport;
    } catch {
      return null;
    }
  }

  /**
   * The buying signals for leads whose site was looked at before 20.11 (their detail has none yet): a few per pass, the
   * home page and robots.txt only. The signals go into the detail and one «сигналы:» line into the notes, where the letter
   * writers and the office read them. A site that does not answer is marked with empty signals so it is not asked again.
   */
  async signalsBatch(limit = 4, read: (url: string) => Promise<SiteSignals | null> = readSignals): Promise<number> {
    const rows = this.db
      .prepare(
        `SELECT id, url, notes, screen_detail FROM leads
          WHERE do_not_contact = 0 AND status IN ('new', 'queued', 'sent', 'replied', 'call') AND screen_state IN ('strong', 'weak')
            AND screen_detail NOT LIKE '%"signals"%' AND NOT ${LeadsService.NO_SITE_SQL}
          ORDER BY CASE status WHEN 'queued' THEN 0 WHEN 'new' THEN 1 ELSE 2 END, id LIMIT ?`,
      )
      .all(limit) as { id: number; url: string; notes: string; screen_detail: string }[];
    let done = 0;
    for (const row of rows) {
      const detail = parseDetail(row.screen_detail);
      if (!detail || !this.hasOwnSite({ url: row.url } as Lead)) continue;
      let signals: SiteSignals | null = null;
      try {
        signals = await read(row.url);
      } catch {
        signals = null;
      }
      // no answer: an empty record (words -1) so the batch moves on; a later full check fills it in
      const stored: SiteSignals = signals ?? { googleAds: false, metaAds: false, schema: [], aiBlocked: [], agency: null, words: -1, h1: false };
      this.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ ...detail, signals: stored }), row.id);
      const line = signals ? signalsLine(signals) : '';
      if (line) {
        const notes = [...row.notes.split('\n').filter((l) => l.trim() !== '' && !/^сигналы:/.test(l)), line].join('\n').slice(0, 5000);
        this.update(row.id, { notes });
      }
      done += 1;
    }
    return done;
  }

  /** CrUX refused the key (its API is not switched on): asked again after this moment (ms), PageSpeed stands in meanwhile. */
  private cruxOffUntil = 0;
  /** PageSpeed looks per pass when CrUX is off: one look runs a whole Lighthouse test (10–40 s). */
  static readonly PSI_TRAFFIC_PER_PASS = 2;

  /**
   * How much each lead USES its site (01.12, Lelouch: «нужны те, кому сайт реально нужен и кто сайтом пользуется»): the
   * home page again for the shop/ordering/analytics traces, Google's Chrome UX Report for real visits (needs the
   * PageSpeed key with the CrUX API on), the sitemap's newest date, and a Shopify store's product count. A few leads per
   * pass, the ones that can still get a letter first. The result goes into the detail's signals and one «активность»
   * line in the notes; the letter queue puts the busiest sites first (readCandidates).
   */
  async activityBatch(limit = 5, read: (url: string) => Promise<SiteSignals | null> = readSignals): Promise<number> {
    const rows = this.db
      .prepare(
        `SELECT id, url, notes, screen_detail FROM leads
          WHERE do_not_contact = 0 AND status IN ('new', 'queued') AND screen_state IN ('strong', 'weak', 'pending')
            AND screen_detail <> '' AND screen_detail NOT LIKE '%"activityAt"%' AND NOT ${LeadsService.NO_SITE_SQL}
          ORDER BY CASE language WHEN 'en' THEN 0 ELSE 1 END, CASE status WHEN 'queued' THEN 0 ELSE 1 END, CASE channel WHEN 'email' THEN 0 ELSE 1 END, screen_score DESC, id LIMIT ?`,
      )
      .all(limit) as { id: number; url: string; notes: string; screen_detail: string }[];
    const today = this.today();
    const key = this.deps.secrets?.get('pagespeed.key') ?? '';
    const psi = { left: LeadsService.PSI_TRAFFIC_PER_PASS };
    let done = 0;
    for (const row of rows) {
      const detail = parseDetail(row.screen_detail);
      if (!detail || !this.hasOwnSite({ url: row.url } as Lead)) continue;
      let host: string;
      try {
        host = new URL(/^https?:\/\//i.test(row.url) ? row.url : `https://${row.url}`).hostname.toLowerCase();
      } catch {
        continue;
      }
      // the page traces: read again when the stored signals are older than the activity fields
      let signals: SiteSignals | null = detail.signals && detail.signals.words >= 0 && detail.signals.store !== undefined ? detail.signals : null;
      if (!signals) {
        try {
          signals = await read(row.url);
        } catch {
          signals = null;
        }
      }
      const s: SiteSignals = { ...(signals ?? detail.signals ?? { googleAds: false, metaAds: false, schema: [], aiBlocked: [], agency: null, words: -1, h1: false }), activityAt: today };
      if (key) {
        const traffic = await this.trafficOf(host, key, psi);
        if (traffic) s.traffic = traffic;
      }
      const sitemap = await this.readText(`https://${host}/sitemap.xml`, 1_500_000);
      s.fresh = sitemap ? sitemapFreshness(sitemap, new Date(nowIso(this.deps.clock))) : null;
      if (s.store === 'Shopify') {
        const shop = shopifyProducts((await this.readText(`https://${host}/products.json?limit=250`, 2_000_000)) ?? '');
        if (shop) {
          s.products = shop.products;
          if (shop.fresh && (!s.fresh || shop.fresh > s.fresh)) s.fresh = shop.fresh;
        }
      }
      this.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ ...detail, signals: s }), row.id);
      const line = activityLine(s, new Date(nowIso(this.deps.clock)));
      const notes = [...row.notes.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('активность')), ...(line ? [line] : [])].join('\n').slice(0, 5000);
      if (notes !== row.notes) this.update(row.id, { notes });
      done += 1;
    }
    // leads looked at while Google could not say their traffic get it now, the ones that can get a letter first
    if (key) {
      const missing = this.db
        .prepare(
          `SELECT id, url, notes, screen_detail FROM leads
            WHERE do_not_contact = 0 AND status IN ('new', 'queued') AND screen_detail LIKE '%"activityAt"%' AND screen_detail NOT LIKE '%"traffic"%'
            ORDER BY CASE language WHEN 'en' THEN 0 ELSE 1 END, CASE status WHEN 'queued' THEN 0 ELSE 1 END, screen_score DESC, id LIMIT ?`,
        )
        .all(Math.max(1, limit - rows.length)) as { id: number; url: string; notes: string; screen_detail: string }[];
      for (const row of missing) {
        const detail = parseDetail(row.screen_detail);
        if (!detail?.signals) continue;
        let host: string;
        try {
          host = new URL(/^https?:\/\//i.test(row.url) ? row.url : `https://${row.url}`).hostname.toLowerCase();
        } catch {
          continue;
        }
        const traffic = await this.trafficOf(host, key, psi);
        if (!traffic) break; // nobody can say it now: next pass
        const s: SiteSignals = { ...detail.signals, traffic };
        this.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ ...detail, signals: s }), row.id);
        const line = activityLine(s, new Date(nowIso(this.deps.clock)));
        const notes = [...row.notes.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('активность')), ...(line ? [line] : [])].join('\n').slice(0, 5000);
        if (notes !== row.notes) this.update(row.id, { notes });
        done += 1;
      }
    }
    return done;
  }

  /**
   * Real visits: CrUX first (fast, 150 a minute); when the key may not use it, Google PageSpeed, whose answer carries the
   * same field data (`originLoadingExperience`), a few times a pass because each look runs a full Lighthouse test.
   */
  private async trafficOf(host: string, key: string, psi: { left: number }): Promise<'yes' | 'no' | null> {
    if (this.deps.clock.now().getTime() >= this.cruxOffUntil) {
      const crux = await this.cruxTraffic(host, key);
      if (crux !== 'off') return crux;
    }
    if (psi.left <= 0) return null;
    psi.left -= 1;
    return this.psiTraffic(host, key);
  }

  /** PageSpeed's own CrUX block: field data for the origin = real visits; an answer without it = too few visits. */
  private async psiTraffic(host: string, key: string): Promise<'yes' | 'no' | null> {
    try {
      const res = await this.deps.http(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(`https://${host}/`)}&strategy=mobile&category=performance&key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(90_000) });
      if (!res.ok) return null;
      const j = (await res.json()) as { originLoadingExperience?: { metrics?: Record<string, unknown> }; loadingExperience?: { metrics?: Record<string, unknown>; origin_fallback?: boolean } };
      const field = j.originLoadingExperience?.metrics ?? j.loadingExperience?.metrics;
      return field && Object.keys(field).length > 0 ? 'yes' : 'no';
    } catch {
      return null;
    }
  }

  /**
   * Real visits of a site by Chrome users (Chrome UX Report): 'yes' when Google publishes field data for the origin (with
   * or without www), 'no' when it has too few visits for that, null when CrUX could not be asked now, 'off' when the key
   * may not use CrUX at all (one warning; asked again in 6 hours).
   */
  private async cruxTraffic(host: string, key: string): Promise<'yes' | 'no' | null | 'off'> {
    const bare = host.replace(/^www\./, '');
    let refused = false;
    for (const origin of [`https://${bare}`, `https://www.${bare}`]) {
      try {
        const res = await this.deps.http(`https://chromeuxreport.googleapis.com/v1/records:queryRecord?key=${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ origin }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          this.deps.health?.ok('crux', 'трафик сайтов лидов (Google CrUX)');
          return 'yes';
        }
        const why = await res.text().catch(() => '');
        if (res.status === 404) continue; // «chrome ux report data not found»: too few visits for this origin
        if (res.status === 403 || /API[_ ]?key|PERMISSION_DENIED|SERVICE_DISABLED|has not been used/i.test(why)) {
          this.cruxOffUntil = this.deps.clock.now().getTime() + 6 * 3_600_000;
          this.deps.health?.fail('crux', 'трафик сайтов лидов (Google CrUX)', {
            error: `Google не пускает ключ к Chrome UX Report (${res.status}): ${googleMessage(why)}`,
            hint: 'в Google Cloud для ключа PageSpeed включи «Chrome UX Report API» (бесплатно, быстрее); пока трафик узнаётся медленнее через PageSpeed (2 лида в минуту)',
          });
          return 'off';
        }
        refused = true; // 429 / 5xx: ask again next pass
      } catch {
        refused = true;
      }
    }
    return refused ? null : 'no';
  }

  /** A public text file of a site (sitemap, products.json), at most `cap` characters; null when it is not there. */
  private async readText(url: string, cap: number): Promise<string | null> {
    try {
      const res = await this.deps.http(url, {
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return null;
      const reader = res.body?.getReader();
      if (!reader) return (await res.text()).slice(0, cap);
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (size < cap) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        chunks.push(value);
        size += value.length;
      }
      void reader.cancel().catch(() => undefined);
      const text = Buffer.concat(chunks).toString('utf8');
      // a site that answers every address with its home page is not a sitemap
      return /<html[\s>]/i.test(text.slice(0, 600)) ? null : text;
    } catch {
      return null;
    }
  }

  /**
   * Google PageSpeed (mobile) for weak leads with a site of their own, one look per lead: a site that needs 5+ seconds
   * to show its main content and scores under 40 becomes a strong lead, with a reason the owner can check on Google
   * himself. Needs the free key (Settings → secrets); without it nothing is asked, the shared quota is always used up.
   * A refusal (quota, outage) ends the batch; the next pass tries again.
   */
  async speedBatch(limit = 3): Promise<{ checked: number; slow: number }> {
    const key = this.deps.secrets?.get('pagespeed.key');
    if (!key) return { checked: 0, slow: 0 };
    const rows = this.db
      .prepare(
        `SELECT id, url FROM leads WHERE status = 'new' AND channel = 'email' AND do_not_contact = 0 AND screen_state = 'weak'
           AND screen_detail NOT LIKE '%"speed"%' AND NOT ${LeadsService.NO_SITE_SQL} ORDER BY id LIMIT ?`,
      )
      .all(limit) as { id: number; url: string }[];
    let checked = 0;
    let slow = 0;
    for (const row of rows) {
      const url = /^https?:\/\//i.test(row.url) ? row.url : `https://${row.url}`;
      let speed: SiteSpeed;
      try {
        const res = await this.deps.http(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=mobile&category=performance&key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(90_000) });
        if (!res.ok) {
          const why = await res.text().catch(() => '');
          // Lighthouse could not open this lead's page (dead site, endless redirect, blank page): a fact about the page,
          // not a broken job. Remember «could not measure» so the queue moves on instead of asking about it every minute.
          // (Google answers 400 OR 500 for that, so the words decide, not the code; a bad key says «API key»)
          const keyProblem = res.status === 403 || /API[_ ]?key|API_KEY|PERMISSION_DENIED|SERVICE_DISABLED/i.test(why);
          if (!keyProblem && res.status !== 429 && /lighthouse|document|NO_FCP|PAGE_HUNG|DNS|ERR_|unable to (reliably )?load|invalid value/i.test(why)) {
            this.deps.health?.ok('pagespeed', 'замер скорости сайтов (PageSpeed)');
            speed = { score: -1, lcp: 0 };
          } else {
            const quota = res.status === 429 || /quota|rate limit/i.test(why);
            const google = res.status >= 500 && !keyProblem;
            this.deps.health?.fail('pagespeed', 'замер скорости сайтов (PageSpeed)', {
              error: `${quota ? 'Google: суточный лимит ключа исчерпан' : google ? 'Google PageSpeed не отвечает' : keyProblem ? 'Google не принял ключ' : 'Google отказал'} (${res.status}): ${googleMessage(why)}`,
              hint: quota ? 'продолжит сам после сброса лимита' : google ? 'это у Google, продолжит сам' : !keyProblem ? 'сообщи Глазу, текст ошибки выше' : 'проверь ключ: Настройки → секреты → Ключ Google PageSpeed (и что PageSpeed Insights API включён в Google Cloud)',
              ...(google ? { after: 3 } : {}),
            });
            break;
          }
        } else {
          this.deps.health?.ok('pagespeed', 'замер скорости сайтов (PageSpeed)');
          const j = (await res.json()) as { lighthouseResult?: { categories?: { performance?: { score?: number | null } }; audits?: Record<string, { numericValue?: number }> } };
          const score = j.lighthouseResult?.categories?.performance?.score;
          const lcp = j.lighthouseResult?.audits?.['largest-contentful-paint']?.numericValue;
          if (typeof score !== 'number' || typeof lcp !== 'number') {
            speed = { score: -1, lcp: 0 }; // the page could not be measured: do not ask again
          } else speed = { score: Math.round(score * 100), lcp: Math.round(lcp / 100) / 10 };
        }
      } catch (error) {
        // one page that Google could not finish in 90 s is a fact about that page: remember it, move on
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
          this.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ ...(parseDetail((this.db.prepare('SELECT screen_detail FROM leads WHERE id = ?').get(row.id) as { screen_detail: string }).screen_detail) ?? { problems: [], builder: null, year: null, reachable: true, checkAlive: false }), speed: { score: -1, lcp: 0 } }), row.id);
          checked += 1;
          continue;
        }
        // no answer at all (network down, DNS): three passes in a row before it counts as broken
        this.deps.health?.fail('pagespeed', 'замер скорости сайтов (PageSpeed)', { error: `нет ответа от Google: ${String(error instanceof Error ? error.message : error).slice(0, 100)}`, hint: 'проверь интернет; если не пройдёт, сообщи Глазу', after: 3 });
        break;
      }
      checked += 1;
      const row2 = this.db.prepare('SELECT screen_detail FROM leads WHERE id = ?').get(row.id) as { screen_detail: string };
      const detail = parseDetail(row2.screen_detail) ?? { problems: [], builder: null, year: null, reachable: true, checkAlive: false };
      if (speed.score >= 0 && isSlow(speed)) {
        slow += 1;
        const problems = [...detail.problems.filter((p) => p !== 'slow'), 'slow' as const];
        const report: SiteReport = { url, problems, builder: detail.builder, year: detail.year, speed, finding: findingFor(problems, detail.builder, detail.year, speed) };
        const lead = this.get(row.id);
        const lines = lead.notes.split('\n').filter((l) => !/^pagespeed\b/i.test(l));
        const manual = lines.some((l) => /^\s*finding\s*:/i.test(l)) && !lines.some((l) => /^site-check\b/i.test(l));
        const kept = manual ? lines : lines.filter((l) => !/^\s*finding\s*:/i.test(l));
        this.update(row.id, { notes: [...kept.filter((l) => l.trim() !== ''), `pagespeed [${this.today()}]: ${speed.score}/100, main content after ${speed.lcp} s (phone)`, ...(manual ? [] : [`finding: ${report.finding}`])].join('\n').slice(0, 5000) });
        this.recordScreen(row.id, report);
      } else {
        this.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ ...detail, speed }), row.id);
      }
    }
    return { checked, slow };
  }

  /** Writes what the look at the site said (how strong a reason to write it is); a strong lead that is still "new" goes to the queue. */
  private recordScreen(id: number, report: SiteReport): void {
    const row = this.db.prepare('SELECT screen_detail, screen_checked_at FROM leads WHERE id = ?').get(id) as { screen_detail: string; screen_checked_at: string | null };
    const wasReachable = row.screen_checked_at ? (parseDetail(row.screen_detail)?.reachable ?? null) : null;
    const niche = (this.db.prepare('SELECT niche FROM leads WHERE id = ?').get(id) as { niche: string } | undefined)?.niche ?? '';
    const screen = screenOf(report, wasReachable, niche);
    // what only the activity pass knows (traffic, sitemap date, products) outlives a new look at the page (01.12)
    const prev = parseDetail(row.screen_detail)?.signals;
    if (prev?.activityAt) {
      const kept = { traffic: prev.traffic, fresh: prev.fresh, products: prev.products, activityAt: prev.activityAt };
      screen.detail.signals = { ...(screen.detail.signals ?? prev), ...Object.fromEntries(Object.entries(kept).filter(([, v]) => v !== undefined)) };
    }
    this.db
      .prepare('UPDATE leads SET screen_state = ?, screen_score = ?, screen_checked_at = ?, screen_detail = ? WHERE id = ?')
      .run(screen.state, screen.score, nowIso(this.deps.clock), JSON.stringify(screen.detail), id);
    const lead = this.get(id);
    if (screen.state === 'strong' && lead.status === 'new' && !lead.doNotContact && lead.emailState !== 'bad') this.update(id, { status: 'queued' });
    // the queue follows the latest look both ways: a lead whose reason fell apart (booking found after all, the business
    // closed, the site gone) leaves it again instead of waiting for a letter that would not be true (04.11: 43 of 71)
    else if (lead.status === 'queued' && (screen.state === 'weak' || screen.state === 'gone')) this.update(id, { status: 'new' });
  }

  private static readonly NO_SITE_SQL =
    "(url = '' OR url LIKE '%instagram.%' OR url LIKE '%facebook.%' OR url LIKE '%tiktok.%' OR url LIKE '%linktr%' OR url LIKE '%yelp.%' OR url LIKE '%booksy.%' OR url LIKE '%fresha.%' OR url LIKE '%fitssey.%' OR url LIKE '%znanylekarz.%' OR url LIKE '%mindbodyonline.%' OR url LIKE '%vagaro.%' OR url LIKE '%google.com/maps%' OR url LIKE '%business.site%' OR url LIKE '%simplybook.%' OR url LIKE '%setmore.%' OR url LIKE '%squareup.com/appointments%' OR url LIKE '%glossgenius.%' OR url LIKE '%styleseat.%')";

  /**
   * Looks at every lead still in play that nobody has looked at yet, a few at a time: the strong ones go to the queue (best first),
   * the weak ones wait, the ones without a site of their own are marked for a manual look. Nothing is ever deleted.
   */
  async analyzeBatch(limit = 30): Promise<{ checked: number; withFinding: number; strong: number }> {
    const now = nowIso(this.deps.clock);
    this.db
      .prepare(`UPDATE leads SET screen_state = 'nosite', screen_checked_at = ? WHERE status IN ('new', 'queued') AND screen_state = 'pending' AND ${LeadsService.NO_SITE_SQL}`)
      .run(now);
    const retryBefore = new Date(this.deps.clock.now().getTime() - 86_400_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT id FROM leads
         WHERE status IN ('new', 'queued') AND do_not_contact = 0 AND NOT ${LeadsService.NO_SITE_SQL}
           AND (screen_state = 'pending' OR (screen_state = 'error' AND screen_checked_at < ?))
         ORDER BY (notes LIKE '%★%') DESC, (channel = 'email') DESC, id LIMIT ?`,
      )
      .all(retryBefore, limit) as { id: number }[];
    const ids = rows.map((r) => r.id);
    let checked = 0;
    let withFinding = 0;
    let strong = 0;
    if (ids.length === 0) return { checked, withFinding, strong };
    await this.tracked({ key: 'screen', kind: 'screen', name: '', total: ids.length }, async (step) => {
      for (let i = 0; i < ids.length; i += 4) {
        const done = await Promise.all(
          ids.slice(i, i + 4).map(async (id) => {
            try {
              return await this.analyzeSite(id);
            } catch {
              // the look itself failed: tried again tomorrow
              this.db.prepare("UPDATE leads SET screen_state = 'error', screen_checked_at = ? WHERE id = ?").run(nowIso(this.deps.clock), id);
              return null;
            } finally {
              step();
            }
          }),
        );
        for (const r of done) {
          if (!r) continue;
          checked += 1;
          if (r.finding) withFinding += 1;
          if (r.lead.screenState === 'strong') strong += 1;
        }
      }
    });
    return { checked, withFinding, strong };
  }

  private searchPausedUntil = 0;

  /**
   * Leads marked "no site of their own" get one polite web search each (a few per pass). A site that looks like theirs goes back to
   * the screening; nothing found stays marked for a manual look and is not searched again. A search that fails pauses searching for half an hour.
   */
  async searchNoSite(limit = 3): Promise<{ searched: number; found: number }> {
    if (this.deps.clock.now().getTime() < this.searchPausedUntil) return { searched: 0, found: 0 };
    const rows = this.db
      .prepare(
        `SELECT id, name, city FROM leads
         WHERE status IN ('new', 'queued') AND do_not_contact = 0 AND screen_state = 'nosite' AND screen_detail NOT LIKE '%"searched":true%'
         ORDER BY (channel = 'email') DESC, id LIMIT ?`,
      )
      .all(limit) as { id: number; name: string; city: string }[];
    let searched = 0;
    let found = 0;
    if (rows.length === 0) return { searched, found };
    await this.tracked({ key: 'search', kind: 'search', name: '', total: rows.length }, async (step) => {
      for (const row of rows) {
        step();
        let site = '';
        try {
          // the part of a long name before a separator is what the domain is named after ("OFF TATTOO | laserowe usuwanie…")
          site = await searchSite(this.deps.http, row.name.split(/\s[|–-]\s|[,(]/)[0]!.trim(), row.city);
        } catch {
          this.searchPausedUntil = this.deps.clock.now().getTime() + 30 * 60_000;
          break;
        }
        searched += 1;
        if (site) {
          found += 1;
          this.db.prepare("UPDATE leads SET url = ?, screen_state = 'pending', screen_detail = '', notes = notes || ? WHERE id = ?").run(site, `
site found by search: ${site}`, row.id);
        } else {
          this.db.prepare("UPDATE leads SET screen_detail = '{\"searched\":true}' WHERE id = ?").run(row.id);
        }
        await new Promise((resolve) => setTimeout(resolve, process.env['VITEST'] ? 0 : 2_500));
      }
    });
    return { searched, found };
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
    const days = (this.db.prepare('SELECT day, COUNT(*) AS n FROM outreach_log WHERE day >= ? GROUP BY day').all(toDayKey(since)) as { day: string; n: number }[]).reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.day]: r.n }), {});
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
    if (lead.status !== 'queued' || !this.hasOwnSite(lead)) return lead;
    const stale = !lead.screenCheckedAt || this.deps.clock.now().getTime() - new Date(lead.screenCheckedAt).getTime() > STALE_DAYS * 86_400_000;
    if (!stale) return lead;
    try {
      await this.analyzeSite(id);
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

  /** Dry run: what an import would do, without writing anything. */
  previewParsed(parsed: ParsedLeads): ImportPreview {
    const existing = this.existingByIdentity();
    const seen = new Set<string>();
    let fresh = 0;
    let duplicates = 0;
    let updates = 0;
    const sample: ImportPreview['sample'] = [];
    for (const { lead } of parsed.rows) {
      const identity = leadIdentity(lead);
      const current = existing.get(identity);
      const duplicate = current !== undefined || seen.has(identity);
      seen.add(identity);
      if (!duplicate) fresh += 1;
      else {
        duplicates += 1;
        if (current && this.mergePlan(current, lead)) updates += 1;
      }
      if (sample.length < 6) sample.push({ name: lead.name, channel: lead.channel, city: lead.city, url: lead.url, duplicate });
    }
    return { total: parsed.rows.length + parsed.errors.length, fresh, duplicates, updates, errors: parsed.errors.slice(0, 50), errorCount: parsed.errors.length, sample };
  }

  private existingByIdentity(): Map<string, Lead> {
    const rows = this.db.prepare('SELECT id FROM leads').all() as { id: number }[];
    const map = new Map<string, Lead>();
    for (const { id } of rows) {
      const lead = this.get(id);
      map.set(leadIdentity(lead), lead);
    }
    return map;
  }

  /**
   * What a re-imported row adds to a lead that already exists: empty fields get filled, the status only moves
   * forward (never back from "replied" to "sent"), a newer last contact wins, unseen note lines are appended.
   * Returns null when the row brings nothing new.
   */
  private mergePlan(current: Lead, row: LeadImportRow): { patch: LeadPatch; lastContactOn: DayKey | null } | null {
    const patch: LeadPatch = {};
    if (!current.url && row.url) patch.url = row.url;
    if (!current.contact && row.contact) patch.contact = row.contact;
    if (!current.niche && row.niche) patch.niche = row.niche;
    if (!current.city && row.city) patch.city = row.city;
    const lines = (text: string): string[] => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const have = new Set(lines(current.notes));
    const extra = lines(row.notes).filter((l) => !have.has(l));
    if (extra.length > 0) patch.notes = [...lines(current.notes), ...extra].join('\n');
    if (STATUS_RANK[row.status] > STATUS_RANK[current.status]) patch.status = row.status;
    const newerContact = row.lastContactOn !== null && (current.lastContactOn === null || row.lastContactOn > current.lastContactOn);
    if (Object.keys(patch).length === 0 && !newerContact) return null;
    return { patch, lastContactOn: newerContact ? row.lastContactOn : null };
  }

  importParsed(parsed: ParsedLeads, file: string): ImportReport {
    const existing = this.existingByIdentity();
    const policy = this.policy();
    const today = this.today();
    let imported = 0;
    let duplicates = 0;
    let updated = 0;
    this.db.transaction(() => {
      for (const { lead } of parsed.rows) {
        const identity = leadIdentity(lead);
        const current = existing.get(identity);
        if (current) {
          duplicates += 1;
          const plan = this.mergePlan(current, lead);
          if (plan && this.applyMerge(current, plan, policy, today)) updated += 1;
          continue;
        }
        const base: OutreachState = { status: 'new', followUpsSent: 0, lastContactOn: lead.lastContactOn, nextFollowUpOn: null, cooldownUntil: null };
        let state =
          lead.status === 'sent' ? afterSend(base, 'initial', lead.lastContactOn ?? today, policy) : afterStatusChange(base, lead.status, today, policy);
        if (lead.nextFollowUpOn) state = { ...state, nextFollowUpOn: lead.nextFollowUpOn };
        const id = this.insert(lead, state, null);
        if (this.isSuppressed(lead.contact)) {
          this.db.prepare("UPDATE leads SET do_not_contact = 1, status = 'paused', next_followup_on = NULL WHERE id = ?").run(id);
        }
        existing.set(identity, this.get(id));
        imported += 1;
      }
    })();
    if (imported > 0) this.deps.activity.add('leads', 'lead.imported', { count: imported });
    if (updated > 0) this.deps.activity.add('leads', 'lead.import_updated', { count: updated });
    return { file, imported, duplicates, updated, errors: parsed.errors, unknownColumns: parsed.unknownColumns };
  }

  private applyMerge(current: Lead, plan: { patch: LeadPatch; lastContactOn: DayKey | null }, policy: FollowUpPolicy, today: DayKey): boolean {
    let state = stateOf(current);
    if (plan.lastContactOn) state = { ...state, lastContactOn: plan.lastContactOn };
    if (plan.patch.status) state = afterStatusChange(state, plan.patch.status, today, policy);
    // a newer contact on a lead already in a sequence moves its next follow-up too
    else if (plan.lastContactOn && state.status === 'sent') state = afterSend({ ...state, followUpsSent: 0 }, 'initial', plan.lastContactOn, policy);
    const next = { ...current, ...plan.patch };
    this.db
      .prepare(
        `UPDATE leads SET url = @url, contact = @contact, niche = @niche, city = @city, notes = @notes, status = @status,
           last_contact_on = @lastContactOn, next_followup_on = @nextFollowUpOn, followups_sent = @followUpsSent,
           cooldown_until = @cooldownUntil, search_text = @searchText, updated_at = @now
         WHERE id = @id`,
      )
      .run({
        id: current.id,
        url: next.url,
        contact: next.contact,
        niche: next.niche,
        city: next.city,
        notes: next.notes,
        status: state.status,
        lastContactOn: state.lastContactOn,
        nextFollowUpOn: state.nextFollowUpOn,
        followUpsSent: state.followUpsSent,
        cooldownUntil: state.cooldownUntil,
        searchText: searchText(next.name, next.url, next.contact, next.niche, next.city, next.notes),
        now: nowIso(this.deps.clock),
      });
    if (state.status !== current.status) this.deps.activity.add('leads', 'lead.status', { name: current.name, status: state.status }, current.id);
    return true;
  }
}
