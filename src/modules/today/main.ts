import { toDayKey, type DayKey } from '@shared/dates';
import type { LeadChannel, LeadStatus } from '@shared/domain';
import type { AppContext } from '@main/core/context';
import { hasTable } from '@main/db/util';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { bidsService } from '@modules/bids/api';
import { gigsService } from '@modules/gigs/api';
import { offerLine, secondChannelMessage } from '@modules/agents/api';
import { leadsService } from '@modules/leads/api';
import { AltarService } from '@modules/altar/api';
import { todayContract, type TodayData } from './contract';

const daysBetween = (from: DayKey, to: DayKey): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Everything that wants an answer today, read from the other modules' tables. Each part is skipped if its module is off. */
export function buildToday(ctx: AppContext): TodayData {
  const today = toDayKey(ctx.clock.now());
  const db = ctx.db;
  const data: TodayData = {
    date: today,
    meters: [],
    contactable: 0,
    mailRestsTill: null,
    queued: 0,
    followUps: [],
    followUpsOn: ctx.settings.section('outreach').followUpOffsets.length > 0,
    screening: { strong: 0, checkAlive: 0, pending: 0, nosite: 0, top: [] },
    replies: [],
    secondChannel: [],
    silentBids: [],
    orders: { total: 0, top: [] },
    gigs: { fresh: 0, top: [] },
    tasks: [],
    altar: { total: 0, top: [] },
    pending: 0,
  };

  if (hasTable(db, 'leads')) {
    const snap = leadsService(ctx).snapshot(today);
    data.meters = snap.meters;
    data.contactable = snap.contactable;
    data.mailRestsTill = snap.mailRestsTill;
    data.queued = snap.queued;
    const due = db
      .prepare(
        "SELECT id, name, channel, next_followup_on AS due FROM leads WHERE status = 'sent' AND do_not_contact = 0 AND next_followup_on IS NOT NULL AND next_followup_on <= ? AND followups_sent < ? ORDER BY next_followup_on, id LIMIT 30",
      )
      .all(today, ctx.settings.section('outreach').followUpOffsets.length) as { id: number; name: string; channel: LeadChannel; due: DayKey }[];
    data.followUps = due.map((r) => ({ id: r.id, name: r.name, channel: r.channel, dueOn: r.due, overdueDays: Math.max(0, daysBetween(r.due, today)) }));
    const open = "status IN ('new', 'queued') AND do_not_contact = 0";
    const count = (extra: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM leads WHERE ${open} AND ${extra}`).get() as { n: number }).n;
    data.screening.strong = count("screen_state = 'strong'");
    data.screening.pending = count("screen_state IN ('pending', 'error')");
    data.screening.nosite = count("screen_state = 'nosite'");
    data.screening.checkAlive = count(`screen_detail LIKE '%"checkAlive":true%'`);
    data.screening.top = (
      db.prepare(`SELECT id, name, city, screen_score AS score, screen_detail AS detail FROM leads WHERE ${open} AND screen_state = 'strong' ORDER BY screen_score DESC, id LIMIT 5`).all() as { id: number; name: string; city: string; score: number; detail: string }[]
    ).map((r) => ({ id: r.id, name: r.name, city: r.city, score: r.score, checkAlive: r.detail.includes('"checkAlive":true') }));
    const replies = db
      .prepare("SELECT id, name, status, last_contact_on FROM leads WHERE status IN ('replied', 'call') ORDER BY updated_at DESC LIMIT 20")
      .all() as { id: number; name: string; status: LeadStatus; last_contact_on: DayKey | null }[];
    data.replies = replies.map((r) => ({ id: r.id, name: r.name, status: r.status, lastContactOn: r.last_contact_on }));
    const cols = (db.prepare('PRAGMA table_info(leads)').all() as { name: string }[]).map((c) => c.name);
    if (cols.includes('alt_channel')) {
      const outbox = hasTable(db, 'agent_outbox');
      const rows = db
        .prepare(
          `SELECT l.id, l.name, l.language, l.alt_channel AS channel, l.alt_contact AS contact, l.last_contact_on AS sentOn,
             ${outbox ? 'o.subject, o.body' : "'' AS subject, '' AS body"}
           FROM leads l ${outbox ? "LEFT JOIN agent_outbox o ON o.lead_id = l.id AND o.status = 'sent'" : ''}
           WHERE l.alt_channel != '' AND l.alt_sent_at IS NULL AND l.do_not_contact = 0 AND l.status NOT IN ('replied', 'call', 'won', 'lost')
           ORDER BY l.auto_reply_at, l.id LIMIT 10`,
        )
        .all() as { id: number; name: string; language: 'en' | 'pl' | 'ru'; channel: 'facebook' | 'instagram' | 'email'; contact: string; sentOn: string | null; subject: string | null; body: string | null }[];
      data.secondChannel = rows.map((r) => ({
        id: r.id,
        name: r.name,
        channel: r.channel,
        contact: r.contact,
        text: secondChannelMessage({ language: r.language, name: r.name, channel: r.channel, offer: offerLine(r.subject ?? '', r.body ?? ''), sentOn: r.sentOn }),
      }));
    }
  }

  if (hasTable(db, 'bids')) {
    data.silentBids = bidsService(ctx)
      .silent(today)
      .map((b) => ({ id: b.id, title: b.title, platform: b.platform, price: b.price, currency: b.currency, waitingDays: b.waitingDays ?? 0 }));
  }

  if (hasTable(db, 'gigs')) {
    const gigs = gigsService(ctx);
    data.gigs.fresh = gigs.freshCount();
    const waiting = gigs.list({ status: 'all', judged: true, everything: false, maxAgeDays: 45, sort: 'fresh', limit: 200 }).filter((g) => g.verdict?.fit && !g.verdict.answer && !g.bid && g.status !== 'applied');
    data.orders = { total: waiting.length, top: waiting.slice(0, 6).map((g) => ({ id: g.id, title: g.title, price: g.verdict?.price ?? null, judgedAt: g.verdict?.judgedAt ?? g.fetchedAt })) };
    data.gigs.top = gigs
      .list({ status: 'new', judged: false, everything: false, maxAgeDays: 3, sort: 'match', limit: 5 })
      .map((g) => ({ id: g.id, title: g.title, source: g.source, budget: g.budget, score: g.score, url: g.url }));
  }

  if (hasTable(db, 'tasks')) {
    data.tasks = (
      db.prepare("SELECT id, title, due_on FROM tasks WHERE status = 'open' AND due_on IS NOT NULL AND due_on <= ? ORDER BY due_on, priority, id LIMIT 20").all(today) as {
        id: number;
        title: string;
        due_on: DayKey | null;
      }[]
    ).map((t) => ({ id: t.id, title: t.title, dueOn: t.due_on }));
  }

  if (hasTable(db, 'altar_items')) {
    const { entries } = new AltarService(ctx).board();
    data.altar = {
      total: entries.length,
      top: [...entries]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 6)
        .map((e) => ({ key: `${e.source}-${e.id}`, kind: e.kind, title: e.title, from: e.agent ?? e.pipeline, createdAt: e.createdAt })),
    };
  }

  if (hasTable(db, 'pending_actions')) {
    data.pending = (db.prepare("SELECT COUNT(*) AS n FROM pending_actions WHERE status = 'pending'").get() as { n: number }).n;
  }
  return data;
}

export default defineModule({
  id: 'today',
  migrations: [],
  ipc: (ctx) => [implement(todayContract, { get: () => buildToday(ctx) })],
});
