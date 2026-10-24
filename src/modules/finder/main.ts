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
});
