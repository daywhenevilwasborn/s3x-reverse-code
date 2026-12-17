import { backgroundJobs } from '@main/core/jobs';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { leadsService, SUPPLY_FLOOR, writableFirstLetters } from '@modules/leads/api';
import { finderContract } from './contract';
import { firmActions, newFirmsPass } from './new-firms';
import { FinderService } from './service';
import { fetchDailyFiles } from './sunbiz-fetch';
import { isSilent } from '@main/core/silence';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const finderService = perContext((ctx: AppContext) => new FinderService(ctx, (input) => void leadsService(ctx).create(input), () => ctx.settings.get()));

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

  actionKinds: (ctx) => firmActions(ctx),

  /** Every 20 minutes: if the US letter queue runs low, the finder looks for new places by itself (see autoFill). */
  start: (ctx) => {
    const tick = async () => {
      try {
        if (!isSilent(ctx)) finderService(ctx).autoFill();
      } catch (error) {
        ctx.log.warn('finder auto-fill failed', error);
      }
      // new Florida companies from the state's files (the mechanic «Новые фирмы»)
      try {
        if (!isSilent(ctx) && ctx.settings.get().reverse.mechanics.newFirms) await fetchDailyFiles(ctx);
      } catch (error) {
        ctx.log.warn('state files fetch failed', error);
      }
      try {
        if (!isSilent(ctx)) await newFirmsPass(ctx, finderService(ctx));
      } catch (error) {
        ctx.log.warn('new firms pass failed', error);
      }
      // the stock of US first letters runs low → a toast (and every 12 h while it stays low), «снова работает» when it refills;
      // three low checks in a row (an hour) before it shouts, so one quiet afternoon does not
      try {
        const n = writableFirstLetters(ctx.db, 'en');
        if (n >= SUPPLY_FLOOR) ctx.health.ok('leads.supply.us', 'запас лидов для писем США');
        else
          ctx.health.fail('leads.supply.us', 'запас лидов для писем США', {
            error: `можно написать первым письмом только ${n} (порог ${SUPPLY_FLOOR})`,
            hint: 'Поиск ищет сам каждые 20 мин; если число не растёт — смотри «Поиск» и проверку сайтов',
            after: 3,
          });
      } catch (error) {
        ctx.log.warn('lead supply check failed', error);
      }
    };
    backgroundJobs.every({ id: 'finder.autofill', label: 'поиск лидов (автозаполнение)', firstMs: 3 * 60_000, everyMs: 20 * 60_000, run: tick });
  },

  stop: () => {
    backgroundJobs.cancel('finder.autofill');
    for (const t of timers) clearTimeout(t);
    timers.clear();
  },
});

const timers = new Set<ReturnType<typeof setTimeout>>();
