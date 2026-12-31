import { defineAction } from '@main/core/actions';
import { backgroundJobs } from '@main/core/jobs';
import { z } from 'zod';
import { ru } from '@renderer/i18n/ru';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { defineTool } from '@main/system/tool-types';
import { hasTable } from '@main/db/util';
import { bidsService } from '@modules/bids/api';
import { DeskError } from '@shared/ipc';
import { gigsContract, JudgedOrderSchema, type GigStatus, type JudgedOrder } from './contract';
import { seedGigsDemo } from './demo';
import { draftOffer } from './offer';
import { intentToAltar } from './intent';
import { GigsService } from './service';
import type { VerdictUndo } from './verdicts';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const gigsService = perContext((ctx: AppContext) => new GigsService(ctx));

const POLL_MS = 3_600_000;
/** Useme alone is read more often: the first offers on an order matter, and the board asks for a pause of 10 s between requests only. */
const USEME_POLL_MS = 1_200_000;
const timers = new Set<ReturnType<typeof setInterval>>();

export default defineModule({
  id: 'gigs',
  migrations,

  ipc: (ctx) => {
    const svc = gigsService(ctx);
    return [
      implement(gigsContract, {
        list: (query) => svc.list(query),
        sources: () => svc.sources(),
        setStatus: ({ id, status }) => svc.setStatus(id, status),
        draft: ({ id }) => {
          const gig = svc.get(id);
          const draft = draftOffer(gig, ctx.settings.section('outreach').portfolioUrl);
          const month = ctx.clock.now().toISOString().slice(0, 7);
          const sentThisMonth = hasTable(ctx.db, 'bids') ? (ctx.db.prepare("SELECT COUNT(*) AS n FROM bids WHERE platform = 'useme' AND sent_on >= ?").get(`${month}-01`) as { n: number }).n : 0;
          return { ...draft, sentThisMonth };
        },
        apply: ({ id, price, days, notes }) => {
          const gig = svc.get(id);
          const bid = bidsService(ctx).create({ platform: gig.source === 'useme' ? 'useme' : 'other', title: gig.title, client: gig.company, url: gig.url, price, currency: 'PLN', days, notes, gigId: gig.id });
          svc.setStatus(id, 'applied');
          ctx.events.emit({ type: 'data:changed', namespace: 'bids' });
          ctx.events.emit({ type: 'data:changed', namespace: 'gigs' });
          return { bidId: bid.id };
        },
        answer: ({ id, answer, why }) => {
          svc.verdicts.answer(id, answer, why);
          ctx.events.emit({ type: 'data:changed', namespace: 'gigs' });
          return svc.get(id);
        },
        verdicts: () => svc.verdicts.stats(),
        refresh: async () => {
          const result = await svc.refresh();
          ctx.events.emit({ type: 'data:changed', namespace: 'gigs' });
          return result;
        },
      }),
    ];
  },

  actionKinds: (ctx) => {
    const svc = gigsService(ctx);
    const z_ = ru.gigs.verdict;
    const changed = (...namespaces: ('gigs' | 'bids')[]) => {
      for (const namespace of namespaces) ctx.events.emit({ type: 'data:changed', namespace });
    };
    const back = (undo: readonly VerdictUndo[]) => ctx.db.transaction(() => [...undo].reverse().forEach((u) => svc.verdicts.back(u)))();
    const known = (url: string): number => {
      const id = svc.verdicts.find(url);
      if (id === null) throw new DeskError('NOT_FOUND', z_.unknown(url));
      return id;
    };
    const judge = (p: { orders: JudgedOrder[] }) => {
      const undo = ctx.db.transaction(() => p.orders.map((o) => svc.verdicts.judge(o)))();
      // offers saved before their order was known find it now
      if (hasTable(ctx.db, 'bids') && bidsService(ctx).linkGigs()) changed('bids');
      svc.verdicts.markSent();
      changed('gigs');
      return { undo, message: z_.judged(p.orders.length, p.orders.filter((o) => o.fit).length) };
    };
    const answer = (p: { url: string; answer: 'yes' | 'no'; why: string }) => {
      const id = known(p.url);
      const undo = [svc.verdicts.answer(id, p.answer, p.why)];
      changed('gigs');
      return { undo, message: z_.answered(svc.get(id).title, p.answer, p.why) };
    };
    const sent = (p: { url: string; price: number; days: number; notes: string }) => {
      const gig = svc.get(known(p.url));
      if (gig.bid) throw new DeskError('CONFLICT', z_.alreadySent(gig.title, gig.bid.id));
      const bid = bidsService(ctx).create({ platform: gig.source === 'useme' ? 'useme' : 'other', title: gig.title, client: gig.company, url: gig.url, price: p.price, currency: 'PLN', days: p.days, notes: p.notes, gigId: gig.id });
      svc.setStatus(gig.id, 'applied');
      changed('gigs', 'bids');
      return { undo: { bidId: bid.id, gigId: gig.id, status: gig.status }, message: z_.sentDone(gig.title, p.price, bid.id) };
    };
    return [
      defineAction({
        kind: 'gigs.judge',
        module: 'gigs',
        outbound: false,
        assistant: true,
        // orders read in full in the owner's browser: each with «suits us or not» and why (gig_lessons first)
        schema: z.object({ orders: z.array(JudgedOrderSchema).min(1).max(40) }),
        describe: (p) => ({ title: z_.judged(p.orders.length, p.orders.filter((o) => o.fit).length), preview: p.orders.map((o) => `${o.fit ? '+' : '–'} ${o.title}: ${o.why}`).join('\n') }),
        execute: (p) => judge(p).message,
        autonomy: { level: 1, run: judge, undo: (data) => (back(data as VerdictUndo[]), changed('gigs'), z_.back) },
      }),
      defineAction({
        kind: 'gigs.answer',
        module: 'gigs',
        outbound: false,
        assistant: true,
        // the owner's own yes or no, said in a terminal's chat; never a guess of what he would say
        schema: z.object({ url: JudgedOrderSchema.shape.url, answer: z.enum(['yes', 'no']), why: z.string().trim().max(400).default('').describe('his reason in his words, when he gave one') }),
        describe: (p) => ({ title: z_.answerTitle(p.answer), preview: [p.url, p.why].filter(Boolean).join(' · ') }),
        execute: (p) => answer(p).message,
        autonomy: { level: 1, run: answer, undo: (data) => (back(data as VerdictUndo[]), changed('gigs'), z_.back) },
      }),
      defineAction({
        kind: 'gigs.sent',
        module: 'gigs',
        outbound: false,
        assistant: true,
        // an offer that already went out on the board: recorded in «Оферты», nothing is sent by this
        schema: z.object({ url: JudgedOrderSchema.shape.url, price: z.number().min(0).max(10_000_000), days: z.number().int().min(1).max(365), notes: z.string().trim().max(3000).default('') }),
        describe: (p) => ({ title: z_.sentTitle(p.price, p.days), preview: p.url }),
        execute: (p) => sent(p).message,
        autonomy: {
          level: 1,
          run: sent,
          undo: (data) => {
            const u = data as { bidId: number; gigId: number; status: GigStatus };
            bidsService(ctx).remove(u.bidId);
            svc.setStatus(u.gigId, u.status);
            changed('gigs', 'bids');
            return z_.back;
          },
        },
      }),
    ];
  },

  counters: (ctx) => {
    const n = gigsService(ctx).freshCount();
    return [{ id: 'gigs.fresh', module: 'gigs', value: n, tone: n > 0 ? 'ok' : 'default', target: { screen: 'gigs' } }];
  },

  reminders: (ctx) => {
    const fresh = gigsService(ctx).freshUseme();
    if (!fresh) return [];
    return [{ key: `gigs:useme:${fresh.batch}`, category: 'signals' as const, ...ru.toasts.gigUseme(fresh.count, fresh.best.title, fresh.best.offers, fresh.best.budget), target: { screen: 'gigs' } }];
  },

  tools: () => [
    defineTool({
      name: 'list_gigs',
      recordType: 'gig',
      description: 'Orders and listings found in public job/freelance feeds, best matches first. Positions are left out. Optional: status (new/saved/applied/skip), q (search), everything (also positions and off-topic listings).',
      args: z.object({
        status: z.enum(['new', 'saved', 'applied', 'skip', 'all']).default('new'),
        q: z.string().max(80).optional(),
        everything: z.boolean().default(false).describe('also positions (jobs) and off-topic listings'),
        limit: z.number().int().min(1).max(30).default(10),
      }),
      run: (args, t) =>
        t.db.all(
          `SELECT id, title, company, source, kind, score, budget, status, url, posted_at
           FROM gigs WHERE ${args.status === 'all' ? '1 = 1' : 'status = ?'} ${args.everything ? '' : "AND score > 0 AND kind <> 'job'"} ${args.q ? "AND lower(title) LIKE ? ESCAPE '\\'" : ''}
           ORDER BY score DESC, COALESCE(posted_at, fetched_at) DESC LIMIT ?`,
          [...(args.status === 'all' ? [] : [args.status]), ...(args.q ? [`%${args.q.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`] : []), args.limit],
        ),
    }),
    defineTool({
      name: 'gig_lessons',
      recordType: 'gig',
      description: 'Read before judging new orders: orders already read in full with the verdict and its reason, the owner\'s yes or no with his reason, and what became of the offer. waiting = only those that suit us and still wait for his answer.',
      args: z.object({ waiting: z.boolean().default(false), limit: z.number().int().min(1).max(80).default(40) }),
      run: (args, t) => {
        const offers = t.db.all("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'bids'", []).length > 0;
        return t.db.all(
          `SELECT g.id, g.title, g.budget, g.offers, g.url, v.fit, v.why, v.price, v.days, v.answer, v.answer_why${offers ? ", b.price AS sent_price, b.status AS offer, b.answer AS client, b.answer_why AS client_why" : ''}
           FROM gig_verdicts v JOIN gigs g ON g.id = v.gig_id ${offers ? 'LEFT JOIN bids b ON b.gig_id = g.id' : ''}
           ${args.waiting ? "WHERE v.fit = 1 AND v.answer = '' AND g.status <> 'applied'" : ''}
           ORDER BY (v.answer <> '') DESC, COALESCE(v.answered_at, v.judged_at) DESC LIMIT ?`,
          [args.limit],
        );
      },
    }),
  ],

  start: (ctx) => {
    const svc = gigsService(ctx);
    const run = () =>
      svc
        .refresh()
        .then(() => {
          ctx.events.emit({ type: 'data:changed', namespace: 'gigs' });
          // strong fresh intent posts (Reddit [Hiring]) go on the Altar within the hour, not at the morning round
          if (intentToAltar(ctx) > 0) ctx.events.emit({ type: 'data:changed', namespace: 'altar' });
        })
        .catch((error: unknown) => ctx.log.warn('gig refresh failed', error));
    const runUseme = () =>
      svc
        .refresh('useme')
        .then(() => ctx.events.emit({ type: 'data:changed', namespace: 'gigs' }))
        .catch((error: unknown) => ctx.log.warn('useme refresh failed', error));
    backgroundJobs.every({ id: 'gigs.refresh', label: 'заказы: все источники', firstMs: 45_000, everyMs: POLL_MS, run });
    backgroundJobs.every({ id: 'gigs.useme', label: 'заказы: Useme', firstMs: USEME_POLL_MS, everyMs: USEME_POLL_MS, run: runUseme });
  },

  stop: () => {
    backgroundJobs.cancel('gigs.refresh');
    backgroundJobs.cancel('gigs.useme');
    for (const t of timers) clearInterval(t);
    timers.clear();
  },

  seedDemo: (ctx) => seedGigsDemo(ctx),
});

// the label of the dashboard counter lives in ru.dashboard.counters['gigs.fresh']
void ru;
