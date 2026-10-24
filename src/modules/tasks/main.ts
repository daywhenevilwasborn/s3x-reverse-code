import { z } from 'zod';
import { addDays, localDateTime, toDayKey } from '@shared/dates';
import { zDayKey, zId, zTitle } from '@shared/schemas';
import { ru } from '@renderer/i18n/ru';
import { defineAction } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { likePattern } from '@main/db/util';
import { implement } from '@main/ipc/router';
import { defineModule, type Reminder } from '@main/module-types';
import { defineTool } from '@main/system/tool-types';
import { tasksContract } from './contract';
import { seedTasksDemo } from './demo';
import { TasksService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const tasksService = perContext((ctx: AppContext) => new TasksService(ctx));

const TASK_COLUMNS = 'id, title, due_on, due_time, priority, project_id, repeat, status, substr(notes, 1, 200) AS notes';

export default defineModule({
  id: 'tasks',
  migrations,

  ipc: (ctx) => {
    const svc = tasksService(ctx);
    return [
      implement(tasksContract, {
        list: ({ view, q, projectId }) => svc.list(view, q, projectId),
        counts: () => svc.counts(),
        get: ({ id }) => svc.get(id),
        create: (input) => svc.create(input),
        quickAdd: ({ text }) => svc.quickAdd(text),
        update: ({ id, patch }) => svc.update(id, patch),
        complete: ({ id }) => svc.complete(id),
        reopen: ({ id }) => svc.reopen(id),
        archive: ({ id }) => svc.archive(id),
        remove: ({ id }) => svc.remove(id),
      }),
    ];
  },

  actionKinds: (ctx) => {
    const svc = tasksService(ctx);
    return [
      defineAction({
        kind: 'task.create',
        module: 'tasks',
        outbound: false,
        assistant: true,
        schema: z.object({
          title: zTitle,
          dueOn: zDayKey.nullable().optional(),
          priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
          projectId: zId.nullable().optional(),
          notes: z.string().max(2000).optional(),
        }),
        describe: (p) => ru.actionKinds.taskCreate(p.title, p.dueOn ?? null),
        execute: (p) => ru.tasksMain.created(svc.create(p).id),
        autonomy: {
          level: 1,
          run: (p) => {
            const task = svc.create(p);
            return { message: ru.tasksMain.created(task.id), undo: { taskId: task.id } };
          },
          undo: (data) => {
            const { taskId } = data as { taskId: number };
            svc.remove(taskId);
            return ru.tasksMain.removed(taskId);
          },
        },
      }),
      defineAction({
        kind: 'task.complete',
        module: 'tasks',
        outbound: false,
        assistant: true,
        schema: z.object({ taskId: zId }),
        describe: (p) => ru.actionKinds.taskComplete(p.taskId, svc.find(p.taskId)?.title ?? '?'),
        execute: (p) => {
          svc.complete(p.taskId);
          return ru.tasksMain.completed(p.taskId);
        },
        autonomy: {
          level: 3,
          run: (p) => {
            const { next } = svc.complete(p.taskId);
            return { message: ru.tasksMain.completed(p.taskId), undo: { taskId: p.taskId, nextId: next?.id ?? null } };
          },
          undo: (data) => {
            const { taskId, nextId } = data as { taskId: number; nextId: number | null };
            if (nextId !== null && svc.find(nextId)) svc.remove(nextId);
            svc.reopen(taskId);
            return ru.tasksMain.reopened(taskId);
          },
        },
      }),
    ];
  },

  tools: () => [
    defineTool({
      name: 'list_tasks_today',
      recordType: 'task',
      description: 'Open tasks due today or overdue, ordered by due date, time and priority (1 = high).',
      args: z.object({}),
      run: (_args, t) => ({
        date: t.today,
        tasks: t.db.all(`SELECT ${TASK_COLUMNS} FROM tasks WHERE status = 'open' AND due_on IS NOT NULL AND due_on <= ? ORDER BY due_on, due_time, priority`, [t.today]),
      }),
    }),
    defineTool({
      name: 'list_tasks',
      recordType: 'task',
      description: "Tasks by view: 'upcoming' (open, due after today), 'all' (open), 'done' (done or archived). Optional query on title/notes and project_id.",
      args: z.object({
        view: z.enum(['upcoming', 'all', 'done']).default('all'),
        query: z.string().max(100).optional(),
        project_id: z.number().int().positive().optional(),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      run: (args, t) => {
        const where = [args.view === 'done' ? "status IN ('done', 'archived')" : "status = 'open'"];
        const params: unknown[] = [];
        if (args.view === 'upcoming') {
          where.push('due_on > ?');
          params.push(t.today);
        }
        if (args.query) {
          where.push("search_text LIKE ? ESCAPE '\\'");
          params.push(likePattern(args.query));
        }
        if (args.project_id) {
          where.push('project_id = ?');
          params.push(args.project_id);
        }
        return t.db.all(`SELECT ${TASK_COLUMNS}, done_at FROM tasks WHERE ${where.join(' AND ')} ORDER BY due_on IS NULL, due_on, priority LIMIT ?`, [...params, args.limit]);
      },
    }),
  ],

  counters: (ctx) => {
    const counts = tasksService(ctx).counts();
    return [{ id: 'tasks.open', module: 'tasks', value: counts.all, secondary: counts.today, tone: 'default', target: { screen: 'tasks', tab: 'today' } }];
  },

  deadlines: (ctx, from, to) =>
    tasksService(ctx)
      .openInRange(from, to)
      .map((task) => ({
        module: 'tasks',
        kind: 'task' as const,
        id: task.id,
        title: task.title,
        due: task.dueOn!,
        time: task.dueTime,
        target: { screen: 'tasks', id: task.id },
      })),

  reminders: (ctx, now) => {
    const today = toDayKey(now);
    const svc = tasksService(ctx);
    const out: Reminder[] = [];
    if (now.getHours() >= ctx.settings.section('notifications').digestHour) {
      const due = svc.counts().today;
      if (due > 0) out.push({ key: `tasks:digest:${today}`, category: 'tasks', ...ru.toasts.tasksToday(due), target: { screen: 'tasks', tab: 'today' } });
    }
    for (const task of svc.openInRange(addDays(today, -1), today)) {
      if (!task.dueTime || !task.dueOn) continue;
      const at = localDateTime(task.dueOn, task.dueTime);
      // fire at the due time, and only within 12 hours of it
      if (now >= at && now.getTime() - at.getTime() < 12 * 3_600_000) {
        out.push({ key: `tasks:due:${task.id}:${task.dueOn}:${task.dueTime}`, category: 'tasks', ...ru.toasts.taskDue(task.title, task.dueTime), target: { screen: 'tasks', id: task.id } });
      }
    }
    return out;
  },

  /** Real event: a task came due (the Summary sends a pulse; at most a few per pass). */
  tick: (ctx, now) => {
    const today = toDayKey(now);
    for (const task of tasksService(ctx).openInRange(today, today).slice(0, 3)) {
      if (ctx.notifications.claim(`pulse:task:${task.id}:${today}`)) ctx.activity.add('tasks', 'task.surfaced', { title: task.title }, task.id);
    }
  },

  search: (ctx, query, limit) => {
    const rows = ctx.db
      .prepare("SELECT id, title, due_on, status FROM tasks WHERE search_text LIKE ? ESCAPE '\\' ORDER BY status = 'open' DESC, due_on LIMIT ?")
      .all(likePattern(query), limit) as { id: number; title: string; due_on: string | null; status: string }[];
    return rows.map((r) => ({
      module: 'tasks',
      kind: 'task',
      id: r.id,
      title: r.title,
      subtitle: [ru.enums.taskStatus[r.status], r.due_on].filter(Boolean).join(' · '),
      target: { screen: 'tasks', id: r.id },
    }));
  },

  seedDemo: (ctx) => seedTasksDemo(ctx, tasksService(ctx)),
});
