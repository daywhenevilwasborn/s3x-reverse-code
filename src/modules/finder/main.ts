import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { leadsService } from '../leads/main';
import { finderContract } from './contract';
import { FinderService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const finderService = perContext((ctx: AppContext) => new FinderService(ctx, (input) => void leadsService(ctx).create(input)));

export default defineModule({
  id: 'finder',
  migrations,

  ipc: (ctx) => {
    const svc = finderService(ctx);
    return [
      implement(finderContract, {
        start: (input) => svc.start(input),
        jobs: () => svc.list(),
        cancel: ({ id }) => svc.cancel(id),
        clear: () => svc.clear(),
        coverage: () => svc.coverage(),
      }),
    ];
  },

  /** Every 20 minutes: if the US letter queue runs low, the finder looks for new places by itself (see autoFill). */
  start: (ctx) => {
    const tick = () => {
      try {
        finderService(ctx).autoFill();
      } catch (error) {
        ctx.log.warn('finder auto-fill failed', error);
      }
    };
    timers.add(setTimeout(tick, 3 * 60_000));
    timers.add(setInterval(tick, 20 * 60_000));
  },

  stop: () => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
  },
});

const timers = new Set<ReturnType<typeof setTimeout>>();
