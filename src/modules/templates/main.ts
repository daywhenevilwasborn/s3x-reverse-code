import { z } from 'zod';
import { LANGUAGES, LEAD_CHANNELS, TEMPLATE_PURPOSES } from '@shared/domain';
import { ru } from '@renderer/i18n/ru';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { defineTool } from '@main/system/tool-types';
import seed from '../../../resources/templates.seed.json';
import { templatesContract } from './contract';
import { TemplatesService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const templatesService = perContext((ctx: AppContext) => new TemplatesService(ctx.db, ctx.clock));

const SeedSchema = z.object({
  version: z.literal(1),
  templates: z.array(
    z.object({
      name: z.string().min(1),
      purpose: z.enum(TEMPLATE_PURPOSES),
      language: z.enum(LANGUAGES),
      channel: z.enum(LEAD_CHANNELS).nullable(),
      notes: z.string(),
      variants: z.array(z.object({ label: z.string().min(1), body: z.string().min(1) })).min(1),
    }),
  ),
});

/** Seeds the example templates from resources/templates.seed.json once, on first start. */
export function seedTemplates(ctx: AppContext): number {
  if (ctx.state.get('templates.seeded')) return 0;
  const svc = templatesService(ctx);
  let created = 0;
  if (svc.count() === 0) {
    for (const template of SeedSchema.parse(seed).templates) {
      svc.save(template);
      created += 1;
    }
  }
  ctx.state.set('templates.seeded', '1');
  return created;
}

export default defineModule({
  id: 'templates',
  migrations,

  init: (ctx) => {
    seedTemplates(ctx);
  },

  ipc: (ctx) => {
    const svc = templatesService(ctx);
    return [
      implement(templatesContract, {
        list: (filter) => svc.list(filter),
        get: ({ id }) => svc.get(id),
        save: (input) => {
          const saved = svc.save(input);
          ctx.activity.add('templates', 'template.saved', { name: saved.name }, saved.id);
          return saved;
        },
        duplicate: ({ id }) => svc.duplicate(id, ru.copySuffix),
        remove: ({ id }) => {
          const template = svc.get(id);
          svc.remove(id);
          ctx.activity.add('templates', 'template.deleted', { name: template.name }, id);
        },
      }),
    ];
  },

  tools: () => [
    defineTool({
      name: 'list_templates',
      recordType: 'template',
      description: 'List outreach message templates (id, name, purpose, language, channel, variant labels). Bodies are included only when with_bodies is true.',
      args: z.object({ language: z.enum(LANGUAGES).optional(), with_bodies: z.boolean().default(false) }),
      run: (args, t) => {
        const templates = t.db.all<{ id: number; name: string; purpose: string; language: string; channel: string | null }>(
          `SELECT id, name, purpose, language, channel FROM templates ${args.language ? 'WHERE language = ?' : ''} ORDER BY id`,
          args.language ? [args.language] : [],
        );
        return templates.map((tpl) => ({
          ...tpl,
          variants: t.db.all<{ id: number; label: string; body?: string }>(
            `SELECT id, label${args.with_bodies ? ', body' : ''} FROM template_variants WHERE template_id = ? ORDER BY sort, id`,
            [tpl.id],
          ),
        }));
      },
    }),
  ],

  search: (ctx, query, limit) => {
    const q = query.toLocaleLowerCase('ru-RU');
    return templatesService(ctx)
      .list()
      .filter((t) => t.name.toLocaleLowerCase('ru-RU').includes(q))
      .slice(0, limit)
      .map((t) => ({
        module: 'templates',
        kind: 'template',
        id: t.id,
        title: t.name,
        subtitle: `${ru.enums.templatePurpose[t.purpose]} · ${ru.enums.languageShort[t.language]}`,
        target: { screen: 'templates', id: t.id },
      }));
  },
});
