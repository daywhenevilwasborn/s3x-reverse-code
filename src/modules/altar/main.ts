import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { hasTable } from '@main/db/util';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { agentsService } from '@modules/agents/main';
import { altarContract } from './contract';
import { AltarService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const altarService = perContext(
  (ctx: AppContext) =>
    new AltarService(ctx, {
      // "redo" goes back to the agent that made the work, as a task in its queue (only while the office is on)
      redo: (agentId, title, brief) => {
        if (hasTable(ctx.db, 'agents')) agentsService(ctx).createTask(agentId, title, brief);
      },
    }),
);

export default defineModule({
  id: 'altar',
  migrations,
  ipc: (ctx) => {
    const svc = altarService(ctx);
    return [
      implement(altarContract, {
        board: () => svc.board(),
        list: (f) => svc.list(f),
        get: ({ id }) => svc.get(id),
        stats: () => svc.stats(),
        submit: (w) => svc.submit(w),
        revise: ({ id, patch }) => svc.revise(id, patch),
        decide: ({ id, verdict, note }) => svc.decide(id, verdict, note),
        published: ({ id, url }) => svc.published(id, url),
        openFile: async ({ id, index }) => {
          const file = svc.get(id).files[index];
          if (file) await ctx.platform.openPath(file);
        },
      }),
    ];
  },
});
