import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { marketContract } from './contract';
import { EtsyApi } from './etsy';
import { MarketService } from './service';
import { VenturesService } from './ventures';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const marketService = perContext(
  (ctx: AppContext) =>
    new MarketService(ctx, {
      api: () => {
        const key = ctx.secrets.get('etsy.key');
        return key ? new EtsyApi(key, (u, i) => ctx.http(u, i)) : null;
      },
    }),
);

export const venturesService = perContext((ctx: AppContext) => new VenturesService(ctx));

export default defineModule({
  id: 'market',
  migrations,
  ipc: (ctx) => {
    const svc = marketService(ctx);
    const ventures = venturesService(ctx);
    return [
      implement(marketContract, {
        ventures: () => ventures.board(),
        ventureStart: (input) => ventures.start(input),
        ventureStop: ({ id }) => ventures.stop(id),
        ventureCell: ({ experimentId, offer }) => ventures.makeCell(experimentId, offer),
        ventureCellClose: ({ id }) => ventures.closeCell(id),
        ventureDecide: ({ family, status, note }) => ventures.decide(family, status, note),
        board: () => svc.board(),
        history: ({ id }) => svc.history(id),
        add: ({ items }) => ({ added: svc.add(items, 'owner') }),
        setActive: ({ id, active }) => svc.setActive(id, active),
        remove: ({ id }) => {
          svc.remove(id);
          return { ok: true as const };
        },
        scan: ({ id }) => svc.measure(id),
        importBrowser: ({ items }) => svc.importBrowser(items),
      }),
    ];
  },
  // the 24/7 watch: one phrase every few minutes through the official API, oldest measurement first
  tick: (ctx, now) => {
    // the tests of the ventures against their limits, once a day
    const day = now.toISOString().slice(0, 10);
    if (ctx.state.get('market.ventures.settled') !== day) {
      ctx.state.set('market.ventures.settled', day);
      venturesService(ctx).settle();
    }
    const svc = marketService(ctx);
    if (!svc.due(now)) return;
    svc.markTried();
    svc
      .scanNext()
      .then((row) => {
        if (row) ctx.health.ok('market.etsy', 'наблюдение за рынком Etsy');
      })
      .catch((error: unknown) => {
        ctx.health.fail('market.etsy', 'наблюдение за рынком Etsy', { error: String(error instanceof Error ? error.message : error).slice(0, 160), hint: 'проверь ключ Etsy API в Настройках → Секреты', after: 3 });
      });
  },
});
