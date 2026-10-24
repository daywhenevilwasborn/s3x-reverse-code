import { toDayKey, type DayKey } from '@shared/dates';
import type { TaskPriority, TaskRepeat, TaskStatus } from '@shared/domain';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { defined, hasTable, likePattern, searchText } from '@main/db/util';
import type { Task, TaskCreate, TaskPatch, TaskView } from './contract';
import { nextOccurrence, parseQuickTask } from './quick-add';

interface TaskRow {
  id: number;
  title: string;
  notes: string;
  due_on: string | null;
  due_time: string | null;
  priority: TaskPriority;
  project_id: number | null;
  project_title: string | null;
  repeat: TaskRepeat;
  status: TaskStatus;
  done_at: string | null;
  created_at: string;
  updated_at: string;
}

const toTask = (r: TaskRow): Task => ({
  id: r.id,
  title: r.title,
  notes: r.notes,
  dueOn: r.due_on,
  dueTime: r.due_time,
  priority: r.priority,
  projectId: r.project_id,
  projectTitle: r.project_title,
  repeat: r.repeat,
  status: r.status,
  doneAt: r.done_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

type Deps = Pick<AppContext, 'db' | 'clock' | 'activity'>;

export class TasksService {
  private readonly withProjects: boolean;

  constructor(private readonly deps: Deps) {
    this.withProjects = hasTable(deps.db, 'projects');
  }

  private get db() {
    return this.deps.db;
  }

  private select(): string {
    return this.withProjects
      ? 'SELECT t.*, p.title AS project_title FROM tasks t LEFT JOIN projects p ON p.id = t.project_id'
      : 'SELECT t.*, NULL AS project_title FROM tasks t';
  }

  today(): DayKey {
    return toDayKey(this.deps.clock.now());
  }

  private viewSql(view: TaskView): { where: string; order: string; params: unknown[] } {
    const today = this.today();
    switch (view) {
      case 'today':
        return { where: "t.status = 'open' AND t.due_on IS NOT NULL AND t.due_on <= ?", order: 't.due_on, t.due_time IS NULL, t.due_time, t.priority, t.id', params: [today] };
      case 'upcoming':
        return { where: "t.status = 'open' AND t.due_on > ?", order: 't.due_on, t.due_time IS NULL, t.due_time, t.priority, t.id', params: [today] };
      case 'all':
        return { where: "t.status = 'open'", order: 't.due_on IS NULL, t.due_on, t.priority, t.id', params: [] };
      case 'done':
        return { where: "t.status IN ('done', 'archived')", order: 't.done_at DESC, t.updated_at DESC, t.id DESC', params: [] };
    }
  }

  list(view: TaskView, q?: string, projectId?: number): Task[] {
    const { where, order, params } = this.viewSql(view);
    const clauses = [where];
    if (q) {
      clauses.push("t.search_text LIKE ? ESCAPE '\\'");
      params.push(likePattern(q));
    }
    if (projectId) {
      clauses.push('t.project_id = ?');
      params.push(projectId);
    }
    const limit = view === 'done' ? 300 : 2000;
    return (this.db.prepare(`${this.select()} WHERE ${clauses.join(' AND ')} ORDER BY ${order} LIMIT ${limit}`).all(...params) as TaskRow[]).map(toTask);
  }

  counts(): Record<TaskView, number> {
    const today = this.today();
    const n = (sql: string, ...params: unknown[]) => (this.db.prepare(`SELECT COUNT(*) AS n FROM tasks t WHERE ${sql}`).get(...params) as { n: number }).n;
    return {
      today: n("t.status = 'open' AND t.due_on IS NOT NULL AND t.due_on <= ?", today),
      upcoming: n("t.status = 'open' AND t.due_on > ?", today),
      all: n("t.status = 'open'"),
      done: n("t.status IN ('done', 'archived')"),
    };
  }

  find(id: number): Task | null {
    const row = this.db.prepare(`${this.select()} WHERE t.id = ?`).get(id) as TaskRow | undefined;
    return row ? toTask(row) : null;
  }

  get(id: number): Task {
    const task = this.find(id);
    if (!task) throw new DeskError('NOT_FOUND', `task #${id} not found`);
    return task;
  }

  create(input: TaskCreate): Task {
    const now = nowIso(this.deps.clock);
    const notes = input.notes ?? '';
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO tasks (title, notes, due_on, due_time, priority, project_id, repeat, status, search_text, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
        )
        .run(input.title, notes, input.dueOn ?? null, input.dueTime ?? null, input.priority ?? 2, input.projectId ?? null, input.repeat ?? 'none', searchText(input.title, notes), now, now)
        .lastInsertRowid,
    );
    this.deps.activity.add('tasks', 'task.created', { title: input.title }, id);
    return this.get(id);
  }

  /** Resolves `#hint` against active project titles (prefix, then substring; case-insensitive). */
  resolveProject(hint: string | null): number | null {
    if (!hint || !this.withProjects) return null;
    const needle = hint.toLocaleLowerCase('ru-RU');
    const projects = this.db.prepare("SELECT id, title FROM projects WHERE stage NOT IN ('delivered', 'paid') ORDER BY id").all() as { id: number; title: string }[];
    const lower = projects.map((p) => ({ id: p.id, title: p.title.toLocaleLowerCase('ru-RU') }));
    return (lower.find((p) => p.title.startsWith(needle)) ?? lower.find((p) => p.title.includes(needle)))?.id ?? null;
  }

  quickAdd(text: string): Task {
    const parsed = parseQuickTask(text, this.today());
    const projectId = this.resolveProject(parsed.projectHint);
    const title = parsed.title || text.trim();
    const notes = parsed.projectHint && projectId === null ? `#${parsed.projectHint}` : '';
    return this.create({ title: title.slice(0, 200), notes, dueOn: parsed.dueOn, dueTime: parsed.dueTime, priority: parsed.priority, repeat: parsed.repeat, projectId });
  }

  update(id: number, rawPatch: TaskPatch): Task {
    const current = this.get(id);
    const next = { ...current, ...defined(rawPatch) };
    if (next.dueTime && !next.dueOn) throw new DeskError('VALIDATION', 'time without a date', [{ path: 'dueTime', code: 'custom', message: 'dayKey' }]);
    this.db
      .prepare(
        `UPDATE tasks SET title = ?, notes = ?, due_on = ?, due_time = ?, priority = ?, project_id = ?, repeat = ?, search_text = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(next.title, next.notes, next.dueOn, next.dueTime, next.priority, next.projectId, next.repeat, searchText(next.title, next.notes), nowIso(this.deps.clock), id);
    return this.get(id);
  }

  complete(id: number): { task: Task; next: Task | null } {
    const task = this.get(id);
    if (task.status !== 'open') throw new DeskError('CONFLICT', `task #${id} is ${task.status}`);
    const now = nowIso(this.deps.clock);
    const nextDue = nextOccurrence(task.dueOn, task.repeat, this.today());
    const nextId = this.db.transaction(() => {
      this.db.prepare("UPDATE tasks SET status = 'done', done_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
      if (task.repeat === 'none' || nextDue === null) return null;
      return Number(
        this.db
          .prepare(
            `INSERT INTO tasks (title, notes, due_on, due_time, priority, project_id, repeat, status, search_text, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
          )
          .run(task.title, task.notes, nextDue, task.dueTime, task.priority, task.projectId, task.repeat, searchText(task.title, task.notes), now, now)
          .lastInsertRowid,
      );
    })();
    this.deps.activity.add('tasks', 'task.done', { title: task.title }, id);
    return { task: this.get(id), next: nextId ? this.get(nextId) : null };
  }

  reopen(id: number): Task {
    this.get(id);
    this.db.prepare("UPDATE tasks SET status = 'open', done_at = NULL, updated_at = ? WHERE id = ?").run(nowIso(this.deps.clock), id);
    return this.get(id);
  }

  archive(id: number): Task {
    this.get(id);
    const now = nowIso(this.deps.clock);
    this.db.prepare("UPDATE tasks SET status = 'archived', done_at = COALESCE(done_at, ?), updated_at = ? WHERE id = ?").run(now, now, id);
    return this.get(id);
  }

  remove(id: number): void {
    const task = this.get(id);
    this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
    this.deps.activity.add('tasks', 'task.deleted', { title: task.title }, id);
  }

  openInRange(from: DayKey, to: DayKey): Task[] {
    return (this.db.prepare(`${this.select()} WHERE t.status = 'open' AND t.due_on BETWEEN ? AND ? ORDER BY t.due_on, t.due_time`).all(from, to) as TaskRow[]).map(toTask);
  }
}
