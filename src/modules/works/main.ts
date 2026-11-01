import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { worksContract } from './contract';
import { WorksService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const worksService = perContext((ctx: AppContext) => new WorksService(ctx));

export default defineModule({
  id: 'works',
  migrations,

  init: (ctx) => {
    worksService(ctx).seedIfEmpty();
  },

  ipc: (ctx) => {
    const svc = worksService(ctx);
    const changed = () => ctx.events.emit({ type: 'data:changed', namespace: 'works' });
    return [
      implement(worksContract, {
        list: () => svc.list(),
        create: async (input) => {
          const work = await svc.create(input);
          changed();
          return work;
        },
        update: async ({ id, patch }) => {
          const work = await svc.update(id, patch);
          changed();
          return work;
        },
        remove: ({ id }) => {
          svc.remove(id);
          changed();
        },
        checkLive: async ({ id }) => {
          const works = await svc.checkLive(id);
          changed();
          return works;
        },
        audit: async ({ id }) => {
          const work = await svc.audit(id);
          changed();
          return work;
        },
        gate: async ({ id }) => {
          const result = await svc.gate(id);
          changed();
          return result;
        },
        syncUseme: async () => {
          const result = await svc.syncUseme();
          changed();
          return result;
        },
        exportPack: () => svc.exportPack(),
      }),
    ];
  },
});
