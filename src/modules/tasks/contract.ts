import { z } from 'zod';
import type { DayKey } from '@shared/dates';
import { TASK_REPEATS, type TaskPriority, type TaskRepeat, type TaskStatus } from '@shared/domain';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zDayKey, zId, zSearch, zTime, zTitle } from '@shared/schemas';

export interface Task {
  id: number;
  title: string;
  notes: string;
  dueOn: DayKey | null;
  dueTime: string | null;
  priority: TaskPriority;
  projectId: number | null;
  /** Resolved when the projects module is active. */
  projectTitle: string | null;
  repeat: TaskRepeat;
  status: TaskStatus;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const TASK_VIEWS = ['today', 'upcoming', 'all', 'done'] as const;
export type TaskView = (typeof TASK_VIEWS)[number];

const zPriority = z.union([z.literal(1), z.literal(2), z.literal(3)]);

const taskFields = z.object({
  title: zTitle,
  notes: z.string().max(5000),
  dueOn: zDayKey.nullable(),
  dueTime: zTime.nullable(),
  priority: zPriority,
  projectId: zId.nullable(),
  repeat: z.enum(TASK_REPEATS),
});
export const TaskPatchSchema = taskFields.partial();
export const TaskCreateSchema = taskFields.partial().required({ title: true });
export type TaskPatch = z.output<typeof TaskPatchSchema>;
export type TaskCreate = z.output<typeof TaskCreateSchema>;

export const TaskQuerySchema = z
  .object({
    view: z.enum(TASK_VIEWS).prefault('today'),
    q: zSearch.optional(),
    projectId: zId.optional(),
  })
  .prefault({});

export const tasksContract = defineContract('tasks', {
  list: query(TaskQuerySchema).returns<Task[]>(),
  counts: query(NoInput).returns<Record<TaskView, number>>(),
  get: query(z.object({ id: zId })).returns<Task>(),
  create: mutation(TaskCreateSchema).returns<Task>(),
  /** One-line quick add with the natural-language parser (date, time, !priority, #project, repeat). */
  quickAdd: mutation(z.object({ text: z.string().trim().min(1).max(500) })).returns<Task>(),
  update: mutation(z.object({ id: zId, patch: TaskPatchSchema })).returns<Task>(),
  /** Marks done; a repeating task spawns its next occurrence. */
  complete: mutation(z.object({ id: zId })).returns<{ task: Task; next: Task | null }>(),
  reopen: mutation(z.object({ id: zId })).returns<Task>(),
  archive: mutation(z.object({ id: zId })).returns<Task>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
});
