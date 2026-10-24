import { z } from 'zod';
import { toDayKey } from '@shared/dates';
import { CONTENT_PLATFORMS, CONTENT_STATUSES } from '@shared/domain';
import { zDayKey, zId } from '@shared/schemas';
import { ru } from '@renderer/i18n/ru';
import { defineAction } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { defineTool } from '@main/system/tool-types';
import { contentContract } from './contract';
import { seedContentDemo } from './demo';
import { ContentService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const contentService = perContext((ctx: AppContext) => new ContentService(ctx));

export default defineModule({
  id: 'content',
  migrations,

  ipc: (ctx) => {
    const svc = contentService(ctx);
    return [
      implement(contentContract, {
        list: (query) => svc.list(query),
        get: ({ id }) => svc.get(id),
        create: (input) => svc.create(input),
        update: ({ id, patch }) => svc.update(id, patch),
        remove: ({ id }) => svc.remove(id),
        attachFiles: async ({ id }) => {
          svc.get(id);
          const files = await ctx.platform.pickOpenFiles({ title: ru.contentMain.attachTitle, multiple: true });
          return files.length ? svc.addFiles(id, files) : svc.get(id);
        },
        detachFile: ({ id, index }) => svc.removeFile(id, index),
        openFile: async ({ id, index }) => ctx.platform.openPath(svc.fileAt(id, index)),
        revealFile: ({ id, index }) => ctx.platform.showItemInFolder(svc.fileAt(id, index)),
        nextSignalNumber: () => svc.nextSignalNumber(),
      }),
    ];
  },

  actionKinds: (ctx) => {
    const svc = contentService(ctx);
    return [
      defineAction({
        kind: 'content.status',
        module: 'content',
        outbound: false,
        assistant: true,
        schema: z.object({ postId: zId, status: z.enum(CONTENT_STATUSES) }),
        describe: (p) => ru.actionKinds.contentStatus(p.postId, svc.find(p.postId)?.title ?? '?', p.status),
        execute: (p) => {
          svc.update(p.postId, { status: p.status });
          return ru.contentMain.statusChanged(p.postId);
        },
        autonomy: {
          level: 3,
          // "posted" is a statement about the outside world: the user says so
          allows: (p) => p.status !== 'posted',
          run: (p) => {
            const before = svc.get(p.postId).status;
            svc.update(p.postId, { status: p.status });
            return { message: ru.contentMain.statusChanged(p.postId), undo: { postId: p.postId, status: before } };
          },
          undo: (data) => {
            const d = data as { postId: number; status: 'idea' | 'draft' | 'ready' | 'posted' };
            svc.update(d.postId, { status: d.status });
            return ru.contentMain.statusChanged(d.postId);
          },
        },
      }),
    ];
  },

  tools: () => [
    defineTool({
      name: 'list_content',
      recordType: 'post',
      description: 'Planned content posts. Optional: date range from/to (YYYY-MM-DD), platform, status. Returns ids, titles, planned dates, status and signal numbers.',
      args: z.object({
        from: zDayKey.optional(),
        to: zDayKey.optional(),
        platform: z.enum(CONTENT_PLATFORMS).optional(),
        status: z.enum(CONTENT_STATUSES).optional(),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      run: (args, t) => {
        const where: string[] = [];
        const params: unknown[] = [];
        if (args.from) {
          where.push('planned_on >= ?');
          params.push(args.from);
        }
        if (args.to) {
          where.push('planned_on <= ?');
          params.push(args.to);
        }
        if (args.platform) {
          where.push('platform = ?');
          params.push(args.platform);
        }
        if (args.status) {
          where.push('status = ?');
          params.push(args.status);
        }
        return t.db.all(
          `SELECT id, title, platform, status, planned_on, planned_time, signal_number, substr(notes, 1, 200) AS notes
           FROM content_posts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY planned_on IS NULL, planned_on LIMIT ?`,
          [...params, args.limit],
        );
      },
    }),
  ],

  deadlines: (ctx, from, to) =>
    contentService(ctx)
      .list({ from, to, unscheduled: false })
      .filter((p) => p.status !== 'posted')
      .map((p) => ({
        module: 'content',
        kind: 'content' as const,
        id: p.id,
        title: `${ru.enums.contentPlatform[p.platform]} · ${p.title}`,
        due: p.plannedOn!,
        time: p.plannedTime,
        target: { screen: 'content', id: p.id },
      })),

  reminders: (ctx, now) => {
    if (now.getHours() < ctx.settings.section('notifications').digestHour) return [];
    const today = toDayKey(now);
    const due = contentService(ctx)
      .list({ from: today, to: today, unscheduled: false })
      .filter((p) => p.status !== 'posted').length;
    return due > 0 ? [{ key: `content:today:${today}`, category: 'deadlines', ...ru.toasts.contentToday(due), target: { screen: 'content' } }] : [];
  },

  search: (ctx, query, limit) =>
    contentService(ctx)
      .list({ q: query, unscheduled: true })
      .slice(0, limit)
      .map((p) => ({
        module: 'content',
        kind: 'post',
        id: p.id,
        title: p.title,
        subtitle: [ru.enums.contentPlatform[p.platform], ru.enums.contentStatus[p.status], p.plannedOn].filter(Boolean).join(' · '),
        target: { screen: 'content', id: p.id },
      })),

  seedDemo: (ctx) => seedContentDemo(ctx, contentService(ctx)),
});
