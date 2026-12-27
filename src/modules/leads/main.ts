import { backgroundJobs } from '@main/core/jobs';
import { checkEmail } from './email-check';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { toDayKey } from '@shared/dates';
import { LANGUAGES, LEAD_CHANNELS, LEAD_STATUSES } from '@shared/domain';
import { DeskError } from '@shared/ipc';
import { zDayKey, zId, zTitle, zUrlOrEmpty } from '@shared/schemas';
import { truncate } from '@shared/text';
import { ru } from '@renderer/i18n/ru';
import { defineAction } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { likePattern } from '@main/db/util';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { defineTool } from '@main/system/tool-types';
import { isCorporate, lookupUkCompany } from './uk-company';
import { leadsContract, type ImportMapping } from './contract';
import { guessMapping, leadsFromCsv, leadsFromRecords, leadsToCsv, type ImportSource } from './csv';
import { sourceFromFileBytes } from './xlsx';
import { seedLeadsDemo } from './demo';
import { decodeTextFile } from './encoding';
import { isFollowUpDue } from './followup';
import { snapshotBefore } from '@main/core/backup';
import { mailRestsTill } from '@main/core/quiet-days';
import { LeadsService, policyFrom, readCandidates, readSentOn, snapshotOf } from './service';
import { parseDetail } from './screen';
import { activityOf, signalsLine, whyNotWrite } from './signals';
import type { SeoReport } from './seo-audit';
import { SUPPLY_FLOOR, writableFirstLetters } from './supply';

interface StagedImport {
  file: string;
  path: string;
  source: ImportSource;
}

interface LinkedSource {
  path: string;
  mapping: ImportMapping;
}

const linkedFile = (ctx: AppContext): string => join(ctx.paths.dataDir, 'lead-source.json');

function readLinked(ctx: AppContext): LinkedSource | null {
  try {
    const raw = JSON.parse(readFileSync(linkedFile(ctx), 'utf8')) as Partial<LinkedSource>;
    return typeof raw.path === 'string' && raw.mapping && typeof raw.mapping === 'object' ? { path: raw.path, mapping: raw.mapping } : null;
  } catch {
    return null;
  }
}
const imports = new WeakMap<AppContext, Map<string, StagedImport>>();

function rememberImport(ctx: AppContext, staged: StagedImport): string {
  const all = imports.get(ctx) ?? new Map<string, StagedImport>();
  imports.set(ctx, all);
  // only the latest few picks are kept; an import is a short, interactive flow
  while (all.size >= 3) all.delete(all.keys().next().value as string);
  const token = `imp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  all.set(token, staged);
  return token;
}

function stagedImport(ctx: AppContext, token: string): StagedImport {
  const staged = imports.get(ctx)?.get(token);
  if (!staged) throw new DeskError('NOT_FOUND', 'import session expired');
  return staged;
}

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

/** Until start() connects the real check (DNS and SMTP to the address's mail server), an address stays «unknown». */
const offlineCheck: typeof checkEmail = async () => ({ state: 'unknown', detail: 'not checked: offline' });
export const leadsService = perContext((ctx: AppContext) => new LeadsService(ctx, offlineCheck));

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const screeningTimers = new Set<ReturnType<typeof setTimeout>>();

export default defineModule({
  id: 'leads',
  migrations,

  ipc: (ctx) => {
    const svc = leadsService(ctx);
    /** a safety copy of the database before a file is merged into the leads */
    const safetyCopy = () => void snapshotBefore(ctx.db, ctx.paths, 'import', ctx.clock.now(), 'import', ctx.log);
    svc.onWork = () => ctx.events.emit({ type: 'data:changed', namespace: 'leads-work' });
    return [
      implement(leadsContract, {
        list: (query) => svc.list(query),
        get: ({ id }) => ({ lead: svc.get(id), history: svc.history(id) }),
        create: (input) => svc.create(input),
        update: ({ id, patch }) => svc.update(id, patch),
        remove: ({ id }) => svc.remove(id),
        enqueue: ({ ids }) => svc.enqueue(ids),
        next: ({ skip }) => svc.nextFresh(skip),
        compose: ({ leadId, kind, templateId, variantId }) => svc.compose(leadId, kind, templateId, variantId),
        markSent: ({ leadId, kind, templateId, variantId }) => svc.markSent(leadId, kind, templateId, variantId),
        outreach: () => svc.snapshot(),
        verifyEmail: ({ id }) => svc.addresses.verifyEmail(id),
        verifyQueue: () => svc.addresses.verifyQueue(),
        bounce: ({ text, leadId, reason }) => svc.addresses.bounce({ text, leadId, reason }),
        optOut: ({ id }) => svc.addresses.optOut(id),
        secondSent: ({ id }) => svc.secondSent(id),
        analyzeSite: ({ id, force }) => svc.checkOne(id, force === true),
        seoAudit: ({ id }) => svc.site.seoAudit(id),
        seoReport: ({ id }) => svc.site.seoReport(id),
        analyzeBatch: () => svc.site.analyzeBatch(),
        screenStats: () => svc.screenStats(),
        activity: () => svc.activity(),
        outcomes: () => svc.outcomes(),
        importCsv: async () => {
          const [file] = await ctx.platform.pickOpenFiles({ title: ru.leadsMain.importTitle, filters: [{ name: 'CSV', extensions: ['csv', 'txt'] }] });
          if (!file) return null;
          if (statSync(file).size > MAX_IMPORT_BYTES) throw new DeskError('VALIDATION', 'file is larger than 5 MB');
          safetyCopy();
          return svc.importer.importParsed(leadsFromCsv(decodeTextFile(readFileSync(file))), basename(file));
        },
        importOpen: async () => {
          const [file] = await ctx.platform.pickOpenFiles({ title: ru.leadsMain.importTitle, filters: [{ name: 'CSV / JSON / XLSX', extensions: ['csv', 'txt', 'json', 'xlsx'] }] });
          if (!file) return null;
          if (statSync(file).size > MAX_IMPORT_BYTES) throw new DeskError('VALIDATION', 'file is larger than 5 MB');
          let source: ImportSource;
          try {
            source = sourceFromFileBytes(readFileSync(file), file);
          } catch (error) {
            throw new DeskError('VALIDATION', error instanceof Error ? error.message : 'unreadable file');
          }
          const token = rememberImport(ctx, { file: basename(file), path: file, source });
          return { token, file: basename(file), columns: source.columns, mapping: guessMapping(source.columns), head: source.records.slice(0, 3), total: source.records.length };
        },
        importPreview: ({ token, mapping }) => {
          const staged = stagedImport(ctx, token);
          return svc.importer.previewParsed(leadsFromRecords(staged.source.records, staged.source.columns, mapping));
        },
        importCommit: ({ token, mapping }) => {
          const staged = stagedImport(ctx, token);
          safetyCopy();
          const report = svc.importer.importParsed(leadsFromRecords(staged.source.records, staged.source.columns, mapping), staged.file);
          imports.get(ctx)?.delete(token);
          writeFileSync(linkedFile(ctx), JSON.stringify({ path: staged.path, mapping } satisfies LinkedSource), 'utf8');
          return report;
        },
        importLinked: () => {
          const linked = readLinked(ctx);
          return linked ? { file: basename(linked.path) } : null;
        },
        importRefresh: () => {
          const linked = readLinked(ctx);
          if (!linked) throw new DeskError('NOT_FOUND', 'no linked file yet: import one through the wizard first');
          if (!existsSync(linked.path)) throw new DeskError('NOT_FOUND', `file is gone: ${linked.path}`);
          if (statSync(linked.path).size > MAX_IMPORT_BYTES) throw new DeskError('VALIDATION', 'file is larger than 5 MB');
          let source: ImportSource;
          try {
            source = sourceFromFileBytes(readFileSync(linked.path), linked.path);
          } catch (error) {
            throw new DeskError('VALIDATION', error instanceof Error ? error.message : 'unreadable file');
          }
          safetyCopy();
          return svc.importer.importParsed(leadsFromRecords(source.records, source.columns, linked.mapping), basename(linked.path));
        },
        exportCsv: async (query) => {
          const { items } = svc.list({ ...query, limit: 5000, offset: 0 });
          const path = await ctx.platform.pickSaveFile({
            title: ru.leadsMain.exportTitle,
            defaultName: `leads-${svc.today()}.csv`,
            filters: [{ name: 'CSV', extensions: ['csv'] }],
          });
          if (!path) return null;
          writeFileSync(path, leadsToCsv(items), 'utf8');
          return { path, count: items.length };
        },
      }),
    ];
  },

  actionKinds: (ctx) => {
    const svc = leadsService(ctx);
    return [
      defineAction({
        kind: 'lead.update',
        module: 'leads',
        outbound: false,
        assistant: true,
        schema: z
          .object({
            leadId: zId,
            status: z.enum(LEAD_STATUSES).optional(),
            nextFollowUpOn: zDayKey.nullable().optional(),
            appendNote: z.string().trim().min(1).max(1000).optional(),
          })
          .refine((p) => p.status !== undefined || p.nextFollowUpOn !== undefined || p.appendNote !== undefined, { message: 'emptyChange' }),
        describe: (p) => {
          const changes: string[] = [];
          if (p.status) changes.push(ru.actionKinds.leadStatusChange(p.status));
          if (p.nextFollowUpOn !== undefined) changes.push(ru.actionKinds.leadFollowUpChange(p.nextFollowUpOn));
          if (p.appendNote) changes.push(ru.actionKinds.leadNoteAppend(truncate(p.appendNote, 120)));
          return ru.actionKinds.leadUpdate(p.leadId, svc.find(p.leadId)?.name ?? '?', changes);
        },
        execute: (p) => {
          const lead = svc.get(p.leadId);
          const notes = p.appendNote ? `${lead.notes ? `${lead.notes}\n` : ''}[${svc.today()}] ${p.appendNote}`.slice(0, 5000) : undefined;
          svc.update(p.leadId, {
            ...(p.status ? { status: p.status } : {}),
            ...(p.nextFollowUpOn !== undefined ? { nextFollowUpOn: p.nextFollowUpOn } : {}),
            ...(notes !== undefined ? { notes } : {}),
          });
          return ru.leadsMain.updated(p.leadId);
        },
        autonomy: {
          level: 3,
          // a status change moves the lead through the outreach sequence: that waits for a click
          allows: (p) => p.status === undefined,
          run: (p) => {
            const lead = svc.get(p.leadId);
            const notes = p.appendNote ? `${lead.notes ? `${lead.notes}\n` : ''}[${svc.today()}] ${p.appendNote}`.slice(0, 5000) : undefined;
            svc.update(p.leadId, {
              ...(p.nextFollowUpOn !== undefined ? { nextFollowUpOn: p.nextFollowUpOn } : {}),
              ...(notes !== undefined ? { notes } : {}),
            });
            return { message: ru.leadsMain.updated(p.leadId), undo: { leadId: p.leadId, notes: lead.notes, nextFollowUpOn: lead.nextFollowUpOn } };
          },
          undo: (data) => {
            const d = data as { leadId: number; notes: string; nextFollowUpOn: string | null };
            svc.update(d.leadId, { notes: d.notes, nextFollowUpOn: d.nextFollowUpOn });
            return ru.leadsMain.updated(d.leadId);
          },
        },
      }),
      defineAction({
        kind: 'lead.create',
        module: 'leads',
        outbound: false,
        assistant: true,
        schema: z.object({
          name: zTitle,
          channel: z.enum(LEAD_CHANNELS),
          url: zUrlOrEmpty.optional(),
          niche: z.string().trim().max(120).optional(),
          city: z.string().trim().max(120).optional(),
          language: z.enum(LANGUAGES).optional(),
          notes: z.string().max(2000).optional(),
        }),
        describe: (p) => ru.actionKinds.leadCreate(p.name, p.channel),
        execute: (p) => ru.leadsMain.created(svc.create({ ...p, status: 'new' }).id),
        autonomy: {
          level: 2,
          run: (p) => {
            const lead = svc.create({ ...p, status: 'new' });
            return { message: ru.leadsMain.created(lead.id), undo: { leadId: lead.id } };
          },
          undo: (data) => {
            const { leadId } = data as { leadId: number };
            svc.remove(leadId);
            return ru.leadsMain.removed(leadId);
          },
        },
      }),
    ];
  },

  tools: () => [
    defineTool({
      name: 'find_leads',
      recordType: 'lead',
      description:
        'Search outreach leads in the local database. Optional filters: free-text query (name, niche, city, url, notes), status, channel, due_today (follow-up due today or overdue). Returns lead records with their ids.',
      args: z.object({
        query: z.string().max(100).optional(),
        status: z.enum(LEAD_STATUSES).optional(),
        channel: z.enum(LEAD_CHANNELS).optional(),
        due_today: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).default(10),
      }),
      run: (args, t) => {
        const where: string[] = [];
        const params: unknown[] = [];
        if (args.query) {
          where.push("search_text LIKE ? ESCAPE '\\'");
          params.push(likePattern(args.query));
        }
        if (args.status) {
          where.push('status = ?');
          params.push(args.status);
        }
        if (args.channel) {
          where.push('channel = ?');
          params.push(args.channel);
        }
        if (args.due_today) {
          where.push("status = 'sent' AND next_followup_on IS NOT NULL AND next_followup_on <= ? AND followups_sent < ?");
          params.push(t.today, t.settings.outreach.followUpOffsets.length);
        }
        const rows = t.db.all<Record<string, unknown>>(
          `SELECT id, name, channel, status, niche, city, url, language, last_contact_on AS last_contact, next_followup_on AS next_follow_up,
                  followups_sent, substr(notes, 1, 200) AS notes
           FROM leads ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT ?`,
          [...params, args.limit],
        );
        return { count: rows.length, leads: rows };
      },
    }),
    defineTool({
      name: 'queue_leads',
      recordType: 'lead',
      description:
        'The queue of leads worth writing to, the busiest sites first (`activity`: real traffic, paid ads, a shop or ordering on the site, upkeep), then the best reason, for ONE language (en = USA, pl = Poland). Only leads that may be contacted: not "do not contact", e-mail not known to be bad, status new or queued, strong or not yet screened. Returns id, name, channel, contact, url, niche, city, language, screen state/score, the notes, and `signals`: buying signals read from their own site (paying for Google/Meta ads, a page AI search cannot read, AI crawlers blocked, no schema, who made the site). A paid-ads signal next to a site problem is the strongest reason to write.',
      // loose on purpose: a strict schema makes some engines refuse the whole call («limit» sent as "3", language forgotten), and the task hops engines for nothing
      args: z.object({ language: z.string().optional(), limit: z.union([z.number(), z.string()]).optional() }),
      run: (raw, t) => {
        const language = (raw.language ?? '').trim().toLowerCase();
        if (!(LANGUAGES as readonly string[]).includes(language)) return { error: 'language is required: "en" for the USA, "pl" for Poland', count: 0, leads: [] };
        const n = Math.round(Number(raw.limit ?? 3));
        const args = { language, limit: Number.isFinite(n) ? Math.min(10, Math.max(1, n)) : 3 };
        // a lead with a letter already decided (waiting to go, sent, or taken off by the reviewer) is not offered
        // again: the writers spent their turns on them and the office reported a stall. The outbox is the agents' table,
        // so it is asked only where it exists (the leads module alone has none).
        const outbox = !!t.db.get<{ n: number }>("SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = 'agent_outbox'", []);
        const decided = outbox
          ? `AND NOT EXISTS (SELECT 1 FROM agent_outbox o WHERE o.lead_id = leads.id AND (o.status IN ('ready', 'held', 'sent') OR (o.status = 'skipped' AND o.issues NOT LIKE '[учебный]%')))`
          : '';
        const rows = t.db.all<Record<string, unknown> & { status: string; screen_score: number; screen_detail: string }>(
          `SELECT id, name, channel, status, contact, url, niche, city, language, screen_state, screen_score, email_state, substr(notes, 1, 700) AS notes, screen_detail
           FROM leads
           WHERE language = ? AND do_not_contact = 0 AND email_state <> 'bad' AND status IN ('new', 'queued') AND screen_state IN ('strong', 'pending', 'nosite')
             AND (channel <> 'email' OR contact <> '') ${decided}
           ORDER BY (status = 'queued') DESC, screen_score DESC, id ASC LIMIT ?`,
          [args.language, Math.min(120, args.limit * 12)],
        );
        // the signals separately: the notes are cut at 700 characters and the «сигналы:» line sits near their end.
        // the busiest sites first (traffic, ads, a shop) inside the same queue state, then the fault's weight
        const leads = rows
          .map(({ screen_detail, ...r }) => {
            const d = parseDetail(String(screen_detail ?? ''));
            const s = d?.signals;
            const a = activityOf(s);
            const skip = r.screen_state === 'nosite' ? null : whyNotWrite(String(r.url ?? ''), d?.problems ?? [], a.score, args.language, `${String(r.name ?? '')} ${String(r.city ?? '')}`);
            return { ...r, signals: s && s.words >= 0 ? signalsLine(s).replace(/^сигналы:\s*/, '') : '', activity: a.score ? `${a.score}: ${a.why.join('; ')}` : '', rank: a.score, skip };
          })
          // not their own site, a chain's branch page, or only «no booking» on a site nobody uses: not offered at all
          .filter((r) => !r.skip)
          .sort((x, y) => Number(y.status === 'queued') - Number(x.status === 'queued') || y.rank - x.rank || y.screen_score - x.screen_score)
          .slice(0, args.limit)
          .map(({ rank: _rank, skip: _skip, ...r }) => r);
        return { count: leads.length, leads };
      },
    }),
    defineTool({
      name: 'site_signals',
      recordType: 'lead',
      description:
        "What a lead's own website says about why they would buy now: paying for Google/Meta ads, how many words a visitor (or an AI assistant that runs no JavaScript) can read, AI crawlers blocked in robots.txt, schema.org types, who made the site (an agency credit), plus the latest claude-seo report (on-page findings and failed AI-readiness checks) when one was made. Read-only.",
      args: z.object({ lead_id: z.union([z.number(), z.string()]) }),
      run: (raw, t) => {
        const id = Math.round(Number(raw.lead_id));
        const row = t.db.get<{ id: number; name: string; url: string; screen_detail: string }>('SELECT id, name, url, screen_detail FROM leads WHERE id = ?', [id]);
        if (!row) return { found: false, id };
        const s = parseDetail(row.screen_detail)?.signals;
        const rep = t.db.get<{ report: string }>('SELECT report FROM seo_reports WHERE lead_id = ? ORDER BY at DESC, id DESC LIMIT 1', [id]);
        let seo: Pick<SeoReport, 'at' | 'title' | 'words' | 'h1' | 'jsonld' | 'page' | 'agent'> | null = null;
        try {
          if (rep) {
            const r = JSON.parse(rep.report) as SeoReport;
            seo = { at: r.at, title: r.title, words: r.words, h1: r.h1, jsonld: r.jsonld, page: r.page.slice(0, 6), agent: r.agent.slice(0, 6) };
          }
        } catch {
          seo = null;
        }
        return { found: true, id: row.id, name: row.name, url: row.url, signals: s && s.words >= 0 ? { ...s, summary: signalsLine(s) } : null, seo_report: seo };
      },
    }),
    defineTool({
      name: 'outreach_status',
      recordType: 'lead',
      cites: (result) => ((result as { follow_up_lead_ids?: number[] }).follow_up_lead_ids ?? []),
      description:
        "Today's outreach numbers: messages marked as sent per channel versus the daily limit, follow-ups due, queued leads and how many contacts are still possible today.",
      args: z.object({}),
      run: (_args, t) => {
        const policy = { offsets: t.settings.outreach.followUpOffsets, replyWindowDays: t.settings.outreach.replyWindowDays, cooldownDays: t.settings.outreach.cooldownDays };
        const candidates = readCandidates(t.db);
        const snap = snapshotOf(candidates, readSentOn(t.db, t.today), t.today, t.settings.outreach.limits, policy, mailRestsTill(t.now, t.settings.reverse.mechanics.holidays));
        const due = candidates.filter((c) => isFollowUpDue(c, t.today, policy)).map((c) => c.id);
        return { date: t.today, ...snap, follow_up_lead_ids: due.slice(0, 20) };
      },
    }),
  ],

  counters: (ctx, today) => {
    const snap = leadsService(ctx).snapshot(today);
    return [
      { id: 'leads.toContact', module: 'leads', value: snap.contactable, tone: 'default', target: { screen: 'leads', tab: 'next' } },
      { id: 'leads.followUpsDue', module: 'leads', value: snap.followUpsDue, tone: snap.followUpsDue > 0 ? 'warn' : 'default', target: { screen: 'leads', tab: 'due' } },
      // the US letters stood still for days unseen; the stock of first letters is always in sight, red when low
      (() => {
        const n = writableFirstLetters(ctx.db, 'en');
        return { id: 'leads.writableUs', module: 'leads', value: n, tone: n < SUPPLY_FLOOR ? ('warn' as const) : ('default' as const), target: { screen: 'leads' } };
      })(),
    ];
  },

  meters: (ctx, today) =>
    leadsService(ctx)
      .snapshot(today)
      .meters.map((m) => ({ id: `leads.${m.channel}`, module: 'leads', label: m.channel, value: m.sent, max: m.limit })),

  deadlines: (ctx, from, to) => {
    const policy = policyFrom(ctx.settings);
    const rows = ctx.db
      .prepare(
        `SELECT id, name, next_followup_on FROM leads
         WHERE status = 'sent' AND next_followup_on BETWEEN ? AND ? AND followups_sent < ? ORDER BY next_followup_on, id LIMIT 50`,
      )
      .all(from, to, policy.offsets.length) as { id: number; name: string; next_followup_on: string }[];
    return rows.map((r) => ({
      module: 'leads',
      kind: 'followup' as const,
      id: r.id,
      title: r.name,
      due: r.next_followup_on,
      time: null,
      target: { screen: 'leads', id: r.id },
    }));
  },

  reminders: (ctx, now) => {
    const prefs = ctx.settings.section('notifications');
    if (now.getHours() < prefs.digestHour) return [];
    const today = toDayKey(now);
    const snap = leadsService(ctx).snapshot(today);
    const out = [];
    if (snap.followUpsDue > 0) {
      out.push({ key: `leads:followups:${today}`, category: 'followUps' as const, ...ru.toasts.followUpsDue(snap.followUpsDue), target: { screen: 'leads', tab: 'next' } });
    }
    const queuedContactable = Math.max(0, snap.contactable - snap.followUpsDue);
    if (queuedContactable > 0 && snap.queued > 0) {
      out.push({ key: `leads:queue:${today}`, category: 'followUps' as const, ...ru.toasts.leadsQueued(queuedContactable), target: { screen: 'leads', tab: 'next' } });
    }
    return out;
  },

  /** Real event: a follow-up became due (the Summary sends a pulse; at most a few per pass). */
  tick: (ctx, now) => {
    const today = toDayKey(now);
    const policy = policyFrom(ctx.settings);
    const rows = ctx.db
      .prepare(
        `SELECT id, name FROM leads WHERE status = 'sent' AND next_followup_on IS NOT NULL AND next_followup_on <= ? AND followups_sent < ? ORDER BY next_followup_on, id LIMIT 3`,
      )
      .all(today, policy.offsets.length) as { id: number; name: string }[];
    for (const r of rows) if (ctx.notifications.claim(`pulse:followup:${r.id}:${today}`)) ctx.activity.add('leads', 'lead.followup_due', { name: r.name }, r.id);
  },

  search: (ctx, query, limit) => {
    const rows = ctx.db
      .prepare("SELECT id, name, channel, status, city FROM leads WHERE search_text LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT ?")
      .all(likePattern(query), limit) as { id: number; name: string; channel: string; status: string; city: string }[];
    return rows.map((r) => ({
      module: 'leads',
      kind: 'lead',
      id: r.id,
      title: r.name,
      subtitle: [ru.enums.leadChannel[r.channel], ru.enums.leadStatus[r.status], r.city].filter(Boolean).join(' · '),
      target: { screen: 'leads', id: r.id },
    }));
  },

  seedDemo: (ctx) => seedLeadsDemo(ctx, leadsService(ctx)),

  init: (ctx) => {
    leadsService(ctx).maintain();
  },

  /** Every lead gets looked at in the background (a few at a time, politely), until none is left waiting; new finder leads join in. */
  start: (ctx) => {
    // the address check talks to real mail servers: only the running app does that
    leadsService(ctx).addresses.checkWith(checkEmail);
    // the Companies House key is used only when UK letters start: try it once now, so a wrong key shows today, not then
    screeningTimers.add(
      setTimeout(() => {
        const key = ctx.secrets.get('companieshouse.key');
        if (!key) return;
        lookupUkCompany(ctx.http, key, '00445790')
          .then((c) => {
            ctx.activity.add('leads', 'uk.key_checked', { ok: isCorporate(c), company: c?.name ?? '' });
            ctx.health.ok('companieshouse', 'проверка компаний UK (Companies House)');
          })
          .catch((e: unknown) => {
            const error = String(e instanceof Error ? e.message : e).slice(0, 120);
            ctx.activity.add('leads', 'uk.key_checked', { ok: false, error });
            ctx.health.fail('companieshouse', 'проверка компаний UK (Companies House)', { error: `ключ не принят: ${error}`, hint: 'Настройки → секреты (нужен Live REST-ключ)' });
          });
      }, 15_000),
    );
    const svc = leadsService(ctx);
    try {
      const out = svc.site.rejudge();
      if (out) ctx.log.info(`leads: ${out} verdicts changed by today's weights (out of the queue or back in it)`);
    } catch (error) {
      ctx.log.warn('leads: judging the stock again failed', error);
    }
    try {
      svc.site.photos.sweep();
    } catch (error) {
      ctx.log.warn('leads: old pictures stayed', error);
    }
    const pass = async () => {
      try {
        const result = await svc.site.analyzeBatch(24);
        const speed = await svc.site.speedBatch(3);
        if (speed.slow > 0) ctx.events.emit({ type: 'data:changed', namespace: 'leads' });
        // the buying signals for leads looked at before (ads, AI readiness, who made the site)
        if ((await svc.site.signalsBatch(4)) > 0) ctx.events.emit({ type: 'data:changed', namespace: 'leads' });
        // how much each lead uses its site: traffic, ads, a shop, upkeep; the letter queue puts the busiest first
        if ((await svc.site.activityBatch(5)) > 0) ctx.events.emit({ type: 'data:changed', namespace: 'leads' });
        // the busy sites: what Google's real visitors on phones go through (the reason to write when nothing is broken)
        if ((await svc.site.fieldBatch(20)).slow > 0) ctx.events.emit({ type: 'data:changed', namespace: 'leads' });
        const lookup = await svc.site.searchNoSite(3);
        if (lookup.found > 0) ctx.events.emit({ type: 'data:changed', namespace: 'leads' });
        // every pass, not only after new sites were looked at (most sent letters went to never-checked addresses)
        if (result.checked > 0 || (await svc.addresses.verifyQueue(4)).checked > 0) ctx.events.emit({ type: 'data:changed', namespace: 'leads' });
        ctx.health.ok('screening', 'проверка сайтов лидов');
      } catch (error) {
        ctx.log.warn('lead screening pass failed', error);
        ctx.health.fail('screening', 'проверка сайтов лидов', { error: String(error instanceof Error ? error.message : error).slice(0, 160), hint: 'подробности в журнале desk.log; сообщи Глазу', after: 3 });
      }
    };
    backgroundJobs.every({ id: 'leads.screening', label: 'проверка сайтов лидов', firstMs: 40_000, everyMs: 60_000, run: pass });
  },

  stop: () => {
    backgroundJobs.cancel('leads.screening');
    for (const t of screeningTimers) clearTimeout(t);
    screeningTimers.clear();
  },
});

