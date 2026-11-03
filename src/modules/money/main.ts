import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { moneyContract } from './contract';
import { MoneyService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const moneyService = perContext((ctx: AppContext) => new MoneyService(ctx));

export default defineModule({
  id: 'money',
  migrations,

  init: (ctx) => {
    moneyService(ctx).seedIfEmpty();
  },

  ipc: (ctx) => {
    const svc = moneyService(ctx);
    const changed = () => ctx.events.emit({ type: 'data:changed', namespace: 'money' });
    return [
      implement(moneyContract, {
        summary: () => svc.summary(),
        save: ({ id, item }) => {
          const saved = svc.save(id, item);
          changed();
          return saved;
        },
        remove: ({ id }) => {
          svc.remove(id);
          changed();
        },
        refreshRates: async () => {
          const rates = await svc.refreshRates();
          changed();
          return rates;
        },
      }),
    ];
  },
});
