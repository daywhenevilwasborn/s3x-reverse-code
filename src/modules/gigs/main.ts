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
import { gigsContract } from './contract';
import { draftOffer } from './offer';
import { intentToAltar } from './intent';
import { GigsService } from './service';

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
        refresh: async () => {
          const result = await svc.refresh();
          ctx.events.emit({ type: 'data:changed', namespace: 'gigs' });
          return result;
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
      description: 'Orders and listings found in public job/freelance feeds, best matches first. Optional: status (new/saved/applied/skip), q (search), everything (also off-topic listings).',
      args: z.object({
        status: z.enum(['new', 'saved', 'applied', 'skip', 'all']).default('new'),
        q: z.string().max(80).optional(),
        everything: z.boolean().default(false),
        limit: z.number().int().min(1).max(30).default(10),
      }),
      run: (args, t) =>
        t.db.all(
          `SELECT id, title, company, source, kind, score, budget, status, url, posted_at
           FROM gigs WHERE ${args.status === 'all' ? '1 = 1' : 'status = ?'} ${args.everything ? '' : 'AND score > 0'} ${args.q ? "AND lower(title) LIKE ? ESCAPE '\\'" : ''}
           ORDER BY score DESC, COALESCE(posted_at, fetched_at) DESC LIMIT ?`,
          [...(args.status === 'all' ? [] : [args.status]), ...(args.q ? [`%${args.q.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`] : []), args.limit],
        ),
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
});

// the label of the dashboard counter lives in ru.dashboard.counters['gigs.fresh']
void ru;
