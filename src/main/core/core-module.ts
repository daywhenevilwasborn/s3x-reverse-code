import { activityContract, actionsContract, appContract, shellContract, windowContract } from '@shared/contracts/core';
import { DeskError } from '@shared/ipc';
import { isHttpUrl } from '@shared/text';
import type { SearchHit } from '@shared/types';
import { migrationsFromFiles } from '../db/migrate';
import { implement } from '../ipc/router';
import { defineModule } from '../module-types';
import type { AppContext } from './context';

const migrations = migrationsFromFiles(
  import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }),
);

/** Merges hits from every module, round-robin so one module cannot crowd out the others. */
function globalSearch(ctx: AppContext, query: string, limit: number): SearchHit[] {
  const perModule: SearchHit[][] = [];
  for (const module of ctx.modules) {
    if (!module.search) continue;
    try {
      perModule.push(module.search(ctx, query, limit));
    } catch (error) {
      ctx.log.warn(`search in ${module.id} failed`, error);
    }
  }
  const merged: SearchHit[] = [];
  for (let i = 0; merged.length < limit && perModule.some((hits) => i < hits.length); i += 1) {
    for (const hits of perModule) {
      const hit = hits[i];
      if (hit && merged.length < limit) merged.push(hit);
    }
  }
  return merged;
}

/** Always-on core: migrations for shared tables plus app/window/shell/actions/activity IPC. */
export const coreModule = defineModule({
  id: 'core',
  migrations,
  counters: (ctx) => {
    const pending = ctx.actions.pendingCount();
    return [{ id: 'actions.pending', module: 'core', value: pending, tone: pending > 0 ? 'warn' : 'default', target: { screen: 'pending' } }];
  },
  ipc: (ctx) => [
    implement(appContract, {
      info: () => ({ ...ctx.platform.appInfo(), dataDir: ctx.paths.dataDir }),
      modules: () => ctx.modules.filter((m) => m.id !== 'core').map((m) => m.id),
      search: ({ q, limit }) => globalSearch(ctx, q, limit),
    }),
    implement(windowContract, {
      minimize: () => ctx.platform.windowControl('minimize'),
      toggleMaximize: () => {
        ctx.platform.windowControl('toggleMaximize');
        return ctx.platform.isMaximized();
      },
      close: () => ctx.platform.windowControl('close'),
      state: () => ({ maximized: ctx.platform.isMaximized() }),
    }),
    implement(shellContract, {
      openExternal: async ({ url }) => {
        if (!isHttpUrl(url)) throw new DeskError('FORBIDDEN', 'only http(s) links can be opened');
        await ctx.platform.openExternal(url);
      },
      copyText: ({ text }) => ctx.platform.copyText(text),
    }),
    implement(actionsContract, {
      list: ({ statuses, limit }) => ctx.actions.list(statuses ? { statuses, limit } : { limit }),
      pendingCount: () => ctx.actions.pendingCount(),
      // the IPC handler is the only caller of confirm(): it runs because the user clicked a button
      confirm: ({ id }) => ctx.actions.confirm(id, { by: 'user' }),
      reject: ({ id }) => ctx.actions.reject(id),
      clearFinished: () => ctx.actions.clearFinished(),
      journal: ({ limit }) => ctx.actions.journal(limit),
      undo: ({ id }) => ctx.actions.undo(id),
    }),
    implement(activityContract, {
      list: ({ limit, beforeId }) => ctx.activity.list(limit, beforeId),
    }),
  ],
});
