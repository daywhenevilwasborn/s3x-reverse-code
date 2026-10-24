import { z } from 'zod';
import { ru } from '@renderer/i18n/ru';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { defineTool } from '@main/system/tool-types';
import { gigsContract } from './contract';
import { GigsService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const gigsService = perContext((ctx: AppContext) => new GigsService(ctx));

const POLL_MS = 3 * 3_600_000;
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
      void svc
        .refresh()
        .then(() => ctx.events.emit({ type: 'data:changed', namespace: 'gigs' }))
        .catch((error: unknown) => ctx.log.warn('gig refresh failed', error));
    setTimeout(run, 45_000);
    timers.add(setInterval(run, POLL_MS));
  },

  stop: () => {
    for (const t of timers) clearInterval(t);
    timers.clear();
  },
});

// the label of the dashboard counter lives in ru.dashboard.counters['gigs.fresh']
void ru;
