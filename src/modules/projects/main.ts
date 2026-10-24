import { z } from 'zod';
import { addDays, diffDays, toDayKey } from '@shared/dates';
import { PROJECT_STAGES } from '@shared/domain';
import { zId } from '@shared/schemas';
import { ru } from '@renderer/i18n/ru';
import { defineAction } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { likePattern } from '@main/db/util';
import { implement } from '@main/ipc/router';
import { defineModule, type Reminder } from '@main/module-types';
import { defineTool } from '@main/system/tool-types';
import { projectsContract } from './contract';
import { seedProjectsDemo } from './demo';
import { ProjectsService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const projectsService = perContext((ctx: AppContext) => new ProjectsService(ctx));

export default defineModule({
  id: 'projects',
  migrations,

  ipc: (ctx) => {
    const svc = projectsService(ctx);
    return [
      implement(projectsContract, {
        list: (query) => svc.list(query),
        get: ({ id }) => ({ project: svc.get(id), events: svc.events(id) }),
        create: (input) => svc.create(input),
        update: ({ id, patch }) => svc.update(id, patch),
        remove: ({ id }) => svc.remove(id),
        addNote: ({ id, text }) => svc.addNote(id, text),
        removeEvent: ({ id }) => svc.removeEvent(id),
        options: () => svc.options(),
        income: () => svc.income(),
        clients: () => svc.clients(),
        saveClient: (input) => svc.saveClient(input),
        removeClient: ({ id }) => svc.removeClient(id),
      }),
    ];
  },

  actionKinds: (ctx) => {
    const svc = projectsService(ctx);
    return [
      defineAction({
        kind: 'project.stage',
        module: 'projects',
        outbound: false,
        assistant: true,
        schema: z.object({ projectId: zId, stage: z.enum(PROJECT_STAGES) }),
        describe: (p) => ru.actionKinds.projectStage(p.projectId, svc.find(p.projectId)?.title ?? '?', p.stage),
        execute: (p) => {
          svc.update(p.projectId, { stage: p.stage });
          return ru.projectsMain.stageChanged(p.projectId);
        },
        autonomy: {
          level: 4,
          // moving to "paid" also marks the money as received: the user says so
          allows: (p) => p.stage !== 'paid',
          run: (p) => {
            const before = svc.get(p.projectId).stage;
            svc.update(p.projectId, { stage: p.stage });
            return { message: ru.projectsMain.stageChanged(p.projectId), undo: { projectId: p.projectId, stage: before } };
          },
          undo: (data) => {
            const d = data as { projectId: number; stage: 'brief' | 'design' | 'build' | 'review' | 'delivered' | 'paid' };
            svc.update(d.projectId, { stage: d.stage });
            return ru.projectsMain.stageChanged(d.projectId);
          },
        },
      }),
    ];
  },

  tools: () => [
    defineTool({
      name: 'get_project',
      recordType: 'project',
      cites: (result) => {
        const id = (result as { project?: { id?: unknown } }).project?.id;
        return typeof id === 'number' ? [id] : [];
      },
      description: 'One project or order by id: client, stage, price, currency, deadline, payment status, links, invoice note and the latest timeline events.',
      args: z.object({ id: z.number().int().positive() }),
      run: (args, t) => {
        const project = t.db.get<Record<string, unknown>>(
          `SELECT p.id, p.title, p.kind, p.stage, p.price_cents / 100.0 AS price, p.currency, p.deadline, p.payment_status, p.links,
                  p.invoice_note, substr(p.notes, 1, 500) AS notes, c.id AS client_id, c.name AS client
           FROM projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.id = ?`,
          [args.id],
        );
        if (!project) return { found: false, id: args.id };
        const events = t.db.all('SELECT id, at, kind, params, text FROM project_events WHERE project_id = ? ORDER BY at DESC, id DESC LIMIT 10', [args.id]);
        return { found: true, project, events };
      },
    }),
    defineTool({
      name: 'list_projects',
      recordType: 'project',
      description: 'List projects and orders. Optional: query (title, client, notes), stage, active_only (not delivered or paid). Returns ids, stages, deadlines and payment status.',
      args: z.object({
        query: z.string().max(100).optional(),
        stage: z.enum(PROJECT_STAGES).optional(),
        active_only: z.boolean().default(false),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      run: (args, t) => {
        const where: string[] = [];
        const params: unknown[] = [];
        if (args.query) {
          where.push("(p.search_text LIKE ? ESCAPE '\\' OR c.search_text LIKE ? ESCAPE '\\')");
          params.push(likePattern(args.query), likePattern(args.query));
        }
        if (args.stage) {
          where.push('p.stage = ?');
          params.push(args.stage);
        }
        if (args.active_only) where.push(`p.stage NOT IN ('delivered', 'paid')`);
        return t.db.all(
          `SELECT p.id, p.title, p.kind, p.stage, p.deadline, p.price_cents / 100.0 AS price, p.currency, p.payment_status, c.name AS client
           FROM projects p LEFT JOIN clients c ON c.id = p.client_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
           ORDER BY p.deadline IS NULL, p.deadline LIMIT ?`,
          [...params, args.limit],
        );
      },
    }),
  ],

  deadlines: (ctx, from, to) =>
    projectsService(ctx)
      .deadlines(from, to)
      .map((p) => ({
        module: 'projects',
        kind: 'project' as const,
        id: p.id,
        title: p.clientName ? `${p.title} · ${p.clientName}` : p.title,
        due: p.deadline!,
        time: null,
        target: { screen: 'projects', id: p.id },
      })),

  reminders: (ctx, now) => {
    const today = toDayKey(now);
    const ahead = ctx.settings.section('notifications').deadlineDaysAhead;
    const out: Reminder[] = [];
    for (const project of projectsService(ctx).deadlines(addDays(today, -14), addDays(today, ahead))) {
      const days = diffDays(today, project.deadline!);
      const target = { screen: 'projects', id: project.id };
      if (days < 0) {
        out.push({ key: `projects:overdue:${project.id}:${project.deadline}`, category: 'deadlines', ...ru.toasts.projectOverdue(project.title), target });
      } else {
        out.push({ key: `projects:deadline:${project.id}:${project.deadline}:${days}`, category: 'deadlines', ...ru.toasts.projectDeadline(project.title, days), target });
      }
    }
    return out;
  },

  search: (ctx, query, limit) =>
    projectsService(ctx)
      .list({ q: query })
      .slice(0, limit)
      .map((p) => ({
        module: 'projects',
        kind: 'project',
        id: p.id,
        title: p.title,
        subtitle: [p.clientName, ru.enums.projectStage[p.stage], p.deadline].filter(Boolean).join(' · '),
        target: { screen: 'projects', id: p.id },
      })),

  seedDemo: (ctx) => seedProjectsDemo(ctx, projectsService(ctx)),
});
