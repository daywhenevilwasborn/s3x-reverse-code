import { defineAction } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { defineTool } from '@main/system/tool-types';
import { z } from 'zod';
import { ru } from '@renderer/i18n/ru';
import { WORK_TYPES, WorkCreateSchema, worksContract, type WorkPatch } from './contract';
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

  actionKinds: (ctx) => {
    const svc = worksService(ctx);
    const changed = () => ctx.events.emit({ type: 'data:changed', namespace: 'works' });
    return [
      defineAction({
        kind: 'works.save',
        module: 'works',
        outbound: false,
        assistant: true,
        // a site by its short name: added when the list has none, otherwise only the given fields change
        schema: WorkCreateSchema,
        describe: (p) => ({ title: ru.works.saveTitle(p.name), preview: [p.url, p.shows].filter(Boolean).join(' · ') }),
        execute: (p) => {
          svc.save(p);
          changed();
          return ru.works.saveTitle(p.name);
        },
        autonomy: {
          level: 1,
          run: (p) => {
            const { id, before } = svc.save(p);
            changed();
            return { message: ru.works.saveTitle(p.name), undo: { id, before } };
          },
          undo: (data) => {
            const { id, before } = data as { id: number; before: WorkPatch | null };
            if (!before) svc.remove(id);
            else svc.write(id, before);
            changed();
            return ru.works.saveBack;
          },
        },
      }),
    ];
  },

  tools: () => [
    defineTool({
      name: 'list_works',
      recordType: 'work',
      description: 'Every page we have live: portfolio sites, tools, samples made for one order. What each one shows a client, its niche and address. Look here for a fitting example before building a new one.',
      args: z.object({ kind: z.enum([...WORK_TYPES, 'all']).default('all') }),
      run: (args, t) =>
        t.db.all(`SELECT id, slug, name, url, niche, kind, shows, live_ok FROM works ${args.kind === 'all' ? '' : 'WHERE kind = ?'} ORDER BY kind, position, id`, args.kind === 'all' ? [] : [args.kind]),
    }),
  ],
});
