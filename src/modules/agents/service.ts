import { DeskError } from '@shared/ipc';
import { truncate } from '@shared/text';
import { nowIso } from '@main/core/clock';
import { hasTable } from '@main/db/util';
import { toDayKey } from '@shared/dates';
import type { AppContext } from '@main/core/context';
import type { Galaxy, AgentDetail, AgentEvent, AgentFeedback, AgentInfo, AgentTask, AgentTaskStatus, Department, TraceMeta } from './contract';
import { eventOf, packMeta, type EventRow } from './run/trace';
import { pickPlaybooks } from './cardinal/playbooks';
import { FOLLOW_UP_TASKS, INITIAL_TASKS, PIPELINES, ROSTER } from './run/roster';
import { OWNER_BAD } from './cardinal/owner-bad';
import { agentNow } from './cardinal/agent-now';
import { correctionsBlock } from './cardinal/memory-sleep';
import { EngineBook } from './run/engine-book';
import { OwnerDesk } from './owner-desk';
import { OfficeDay } from './office-day';
import { OWNER_WAITS, standingLetters } from './owner-waits';
import { noteSkillUses, pickSkills } from '@modules/habitat/api';
import { GOAL_VERDICTS, goalVerdict, type GoalVerdict, VERDICT_TEXT } from './run/goal-verdict';
import { closingLine, intentBlock, intentOf, type Intent } from './intent';

interface AgentRow {
  id: number;
  slug: string;
  name: string;
  department: string;
  role: string;
  goal: string;
  rules: string;
  tools: string;
  skills: string;
  feeds: string;
  scope: string;
  files: string;
  outbound: number;
  prefer_slot: number;
  open: number;
  waiting: number;
  waiting_owner: number;
  running: number;
  good: number;
  bad: number;
  done: number;
  failed: number;
  bonus: number;
  grant_layer: number | null;
}
interface TaskRow {
  id: number;
  agent_id: number;
  agent_name: string;
  title: string;
  brief: string;
  status: string;
  result: string;
  log: string;
  created_at: string;
  updated_at: string;
}
export interface PipelineStageState {
  agent: string;
  agentName: string;
  title: string;
  taskId: number | null;
  status: AgentTaskStatus | 'pending';
}

interface FeedbackRow {
  id: number;
  agent_id: number;
  task_id: number | null;
  verdict: 'good' | 'bad';
  note: string;
  created_at: string;
}

const list = (json: string): string[] => {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

const AGENT_SQL = `
  SELECT a.*,
    (SELECT COUNT(*) FROM agent_tasks t WHERE t.agent_id = a.id AND t.status IN ('queued', 'running', 'waiting')) AS open,
    (SELECT COUNT(*) FROM agent_tasks t WHERE t.agent_id = a.id AND t.status = 'waiting') AS waiting,
    (SELECT COUNT(*) FROM agent_tasks t WHERE t.agent_id = a.id AND ${OWNER_WAITS}) AS waiting_owner,
    (SELECT COUNT(*) FROM agent_tasks t WHERE t.agent_id = a.id AND t.status = 'running') AS running,
    (SELECT COUNT(*) FROM agent_feedback f WHERE f.agent_id = a.id AND f.verdict = 'good') AS good,
    (SELECT COUNT(*) FROM agent_feedback f WHERE f.agent_id = a.id AND f.verdict = 'bad') AS bad,
    (SELECT COUNT(*) FROM agent_tasks t WHERE t.agent_id = a.id AND t.status = 'done') AS done,
    (SELECT COUNT(*) FROM agent_tasks t WHERE t.agent_id = a.id AND t.status = 'failed') AS failed,
    (SELECT COALESCE(SUM(x.delta), 0) FROM agent_xp x WHERE x.agent_id = a.id) AS bonus,
    (SELECT g.layer FROM agent_grants g WHERE g.agent_id = a.id) AS grant_layer
  FROM agents a`;

const toAgent = (r: AgentRow): AgentInfo => ({
  id: r.id,
  slug: r.slug,
  name: r.name,
  department: r.department as Department,
  role: r.role,
  goal: r.goal,
  rules: r.rules,
  tools: list(r.tools),
  skills: list(r.skills),
  feeds: list(r.feeds),
  scope: (['brand', 'client'].includes(r.scope) ? r.scope : 'shared') as AgentInfo['scope'],
  files: list(r.files),
  outbound: r.outbound === 1,
  preferSlot: r.prefer_slot,
  open: r.open,
  waiting: r.waiting,
  waitingOwner: r.waiting_owner,
  running: r.running,
  good: r.good,
  bad: r.bad,
  done: r.done,
  failed: r.failed,
  bonus: r.bonus,
  grant: r.grant_layer,
});

const toTask = (r: TaskRow): AgentTask => ({
  id: r.id,
  agentId: r.agent_id,
  agentName: r.agent_name,
  title: r.title,
  brief: r.brief,
  status: r.status as AgentTaskStatus,
  result: r.result,
  log: r.log,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toFeedback = (r: FeedbackRow): AgentFeedback => ({
  id: r.id,
  agentId: r.agent_id,
  taskId: r.task_id,
  verdict: r.verdict,
  note: r.note,
  createdAt: r.created_at,
});

const TASK_SQL = 'SELECT t.*, a.name AS agent_name FROM agent_tasks t JOIN agents a ON a.id = t.agent_id';

/**
 * A lesson the owner's later decision overturned, marked where the writer reads it. Once the US writers learned «the
 * portfolio link in EVERY letter»; a test in the owner's Gmail showed that link sends the letter to Spam, so the
 * first US letter carries no link. The old lessons stay in the history, their copy in the brief says they are void.
 */
export function supersededLesson(slug: string, note: string): string {
  if (!/^letters(?:-us\d)?$/.test(slug)) return note;
  if (!/портфолио|portfolio|pages\.dev/i.test(note)) return note;
  return `${note} [ОТМЕНЕНО 01.12 в части ссылки: в первом письме США ссылок больше нет никаких (с ссылкой madetobetouched.pages.dev Gmail кладёт письмо в Спам), работы показываем в ответе]`;
}

/** What the office's records need from the app; the parts of the service (engines, owner desk, the day) share it. */
export type AgentsServiceDeps = Pick<AppContext, 'db' | 'clock' | 'activity' | 'events' | 'secrets' | 'settings'>;

export class AgentsService {
  /** The model engines: list, budget, spend, ledger, leash. */
  readonly engineBook: EngineBook;

  /** What waits on the owner: decisions, proposals, questions, and the answers to them. */
  readonly ownerDesk: OwnerDesk;

  /** The office's own day: the routine jobs it queues itself, the scout, the report of what happened while away. */
  readonly officeDay: OfficeDay;

  constructor(private readonly deps: AgentsServiceDeps) {
    this.engineBook = new EngineBook(this, deps);
    this.ownerDesk = new OwnerDesk(this, deps);
    this.officeDay = new OfficeDay(this, deps);
  }

  private get db() {
    return this.deps.db;
  }

  /** Hires the letter writer of a newly added mailbox (from roster.ts); an existing one stays as it is, with its level. */
  ensureWriter(slug: string): void {
    if (this.db.prepare('SELECT 1 FROM agents WHERE slug = ?').get(slug)) return;
    const i = ROSTER.findIndex((a) => a.slug === slug);
    const a = ROSTER[i];
    if (!a) return;
    this.db
      .prepare('INSERT INTO agents (slug, name, department, role, goal, rules, tools, skills, feeds, scope, files, outbound, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(a.slug, a.name, a.department, a.role, a.goal, a.rules, JSON.stringify(a.tools), JSON.stringify(a.skills), JSON.stringify(a.feeds), a.scope, JSON.stringify(a.files), a.outbound ? 1 : 0, i);
  }

  /** Lets go of an extra mailbox's writer that never worked; one with tasks stays (its level and history are kept). */
  dropWriter(slug: string): void {
    const row = this.db.prepare('SELECT id FROM agents WHERE slug = ?').get(slug) as { id: number } | undefined;
    if (!row) return;
    if (this.db.prepare('SELECT 1 FROM agent_tasks WHERE agent_id = ? LIMIT 1').get(row.id)) return;
    try {
      this.db.prepare('DELETE FROM agents WHERE id = ?').run(row.id);
    } catch {
      // something else still points at it: it stays, resting without a mailbox
    }
  }

  /**
   * Keeps the stock roster in step with roster.ts: adds missing agents and refreshes the stock fields of
   * existing ones (there is no editor for them yet). Tasks, feedback and engines are never touched.
   */
  seed(): void {
    // nothing can be running at start: a task left «в работе» by a closed app goes back to the queue and says so
    const left = this.db.prepare("SELECT id, checkpoint FROM agent_tasks WHERE status = 'running'").all() as { id: number; checkpoint: string }[];
    this.db.prepare("UPDATE agent_tasks SET status = 'queued' WHERE status = 'running'").run();
    for (const t of left) this.appendLog(t.id, t.checkpoint ? 'приложение было закрыто: продолжу с сохранённого шага' : 'приложение было закрыто: начну задачу заново', 'wait');
    const exists = this.db.prepare('SELECT 1 FROM agents WHERE slug = ?');
    const insert = this.db.prepare(
      'INSERT INTO agents (slug, name, department, role, goal, rules, tools, skills, feeds, scope, files, outbound, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const update = this.db.prepare(
      'UPDATE agents SET name = ?, department = ?, role = ?, goal = ?, rules = ?, tools = ?, skills = ?, feeds = ?, scope = ?, files = ?, outbound = ?, sort = ? WHERE slug = ?',
    );
    // the writer of an extra mailbox is hired when its mailbox is added (ensureWriter), not before
    const boxes = new Set((this.db.prepare('SELECT id FROM agent_mailboxes').all() as { id: string }[]).map((r) => r.id));
    ROSTER.forEach((a, i) => {
      const common = [a.name, a.department, a.role, a.goal, a.rules, JSON.stringify(a.tools), JSON.stringify(a.skills), JSON.stringify(a.feeds), a.scope, JSON.stringify(a.files), a.outbound ? 1 : 0, i] as const;
      if (exists.get(a.slug)) update.run(...common, a.slug);
      else if (!a.mailbox || a.mailbox === 'us' || a.mailbox === 'pl' || boxes.has(a.mailbox)) insert.run(a.slug, ...common);
    });
    this.db.prepare('UPDATE agents SET goal = (SELECT goal FROM agent_overrides o WHERE o.slug = agents.slug), rules = (SELECT rules FROM agent_overrides o WHERE o.slug = agents.slug) WHERE slug IN (SELECT slug FROM agent_overrides)').run();
    this.engineBook.seedEngines();
    this.seedPipelines();
    if (this.meta('first_tasks') !== '1') {
      const now = nowIso(this.deps.clock);
      const find = this.db.prepare('SELECT id FROM agents WHERE slug = ?');
      const add = this.db.prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?)");
      for (const t of INITIAL_TASKS) {
        const row = find.get(t.agent) as { id: number } | undefined;
        if (row) add.run(row.id, t.title, t.brief, now, now);
      }
      this.setMeta('first_tasks', '1');
    }
    for (const t of FOLLOW_UP_TASKS) {
      if (this.meta(t.key) === '1') continue;
      const row = this.db.prepare('SELECT id FROM agents WHERE slug = ?').get(t.agent) as { id: number } | undefined;
      if (row) this.db.prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?)").run(row.id, t.title, t.brief, nowIso(this.deps.clock), nowIso(this.deps.clock));
      this.setMeta(t.key, '1');
    }
  }

  /** Removes a task that has not started yet (undo of a hand-off made by the Eye). */
  deleteQueuedTask(id: number): boolean {
    return this.db.prepare("DELETE FROM agent_tasks WHERE id = ? AND status = 'queued'").run(id).changes > 0;
  }

  /** Stops a conveyor that has not started yet: its first stage leaves the queue and the run is closed. */
  cancelRun(runId: number): boolean {
    const first = this.db.prepare('SELECT id FROM agent_tasks WHERE run_id = ? ORDER BY stage LIMIT 1').get(runId) as { id: number } | undefined;
    if (!first || !this.deleteQueuedTask(first.id)) return false;
    this.db.prepare("UPDATE agent_runs SET status = 'failed', updated_at = ? WHERE id = ?").run(nowIso(this.deps.clock), runId);
    return true;
  }

  /** S3X://SYSTEM's dispatcher: the kind of work a task is and where it came from (REVERSE or a terminal). */
  taskMeta(id: number): { kind: string; origin: string } {
    return (this.db.prepare('SELECT kind, origin FROM agent_tasks WHERE id = ?').get(id) as { kind: string; origin: string } | undefined) ?? { kind: '', origin: '' };
  }

  setKind(id: number, kind: string): void {
    this.db.prepare("UPDATE agent_tasks SET kind = ? WHERE id = ? AND kind = ''").run(kind, id);
  }

  /** The slot of the engine that answered this task last. */
  engineSlot(id: number): number | null {
    return (this.db.prepare('SELECT engine_slot AS slot FROM agent_tasks WHERE id = ?').get(id) as { slot: number | null } | undefined)?.slot ?? null;
  }

  /** The engine and model that gave a task's answer: the quality ledger reads it. */
  markEngine(id: number, slot: number, model: string): void {
    this.db.prepare('UPDATE agent_tasks SET engine_slot = ?, engine_model = ? WHERE id = ?').run(slot, model, id);
  }

  paused(): boolean {
    return this.meta('paused') === '1';
  }

  setPaused(on: boolean): void {
    this.setMeta('paused', on ? '1' : '0');
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
  }

  checkpoint(id: number): string {
    return (this.db.prepare('SELECT checkpoint FROM agent_tasks WHERE id = ?').get(id) as { checkpoint: string } | undefined)?.checkpoint ?? '';
  }

  saveCheckpoint(id: number, json: string): void {
    this.db.prepare('UPDATE agent_tasks SET checkpoint = ? WHERE id = ?').run(json.slice(0, 400_000), id);
  }

  seedPipelines(): void {
    const exists = this.db.prepare('SELECT id FROM agent_pipelines WHERE slug = ?');
    PIPELINES.forEach((p, i) => {
      const row = exists.get(p.slug) as { id: number } | undefined;
      if (row) this.db.prepare('UPDATE agent_pipelines SET name = ?, about = ?, steps = ?, sort = ? WHERE id = ?').run(p.name, p.about, JSON.stringify(p.steps), i, row.id);
      else this.db.prepare('INSERT INTO agent_pipelines (slug, name, about, steps, sort) VALUES (?, ?, ?, ?, ?)').run(p.slug, p.name, p.about, JSON.stringify(p.steps), i);
    });
  }

  /** Puts the first stage of a conveyor into its agent's queue. */
  startPipeline(slug: string, input = ''): number {
    const p = this.db.prepare('SELECT id, name, steps FROM agent_pipelines WHERE slug = ?').get(slug) as { id: number; name: string; steps: string } | undefined;
    if (!p) throw new DeskError('NOT_FOUND', `конвейер «${slug}» не найден`);
    const steps = JSON.parse(p.steps) as { agent: string; title: string; brief: string }[];
    const now = nowIso(this.deps.clock);
    const runId = Number(this.db.prepare('INSERT INTO agent_runs (pipeline_id, input, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(p.id, input, 'running', now, now).lastInsertRowid);
    this.stageTask(runId, p.name, steps, 0, input, '');
    this.deps.activity.add('agents', 'pipeline.start', { pipeline: p.name }, runId);
    return runId;
  }

  /**
   * The headquarters' plan for a goal becomes a conveyor of its own (slug goal-<task>): the stages one after another, each
   * with the previous result, and Llivel's summary at the end. Returns the run id.
   */
  startPlan(taskId: number, goal: string, steps: { agent: string; title: string; brief: string }[], context = ''): number {
    if (steps.length === 0) throw new DeskError('VALIDATION', 'в плане нет стадий');
    const slug = `goal-${taskId}`;
    const short = goal.length > 60 ? `${goal.slice(0, 59)}…` : goal;
    const all = [...steps, { agent: 'llivel', title: `Итог конвейера «Цель: ${short}»`, brief: 'Ответь на цель по результатам стадий и скажи, достигнута ли она.' }];
    const max = (this.db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM agent_pipelines').get() as { m: number }).m;
    const row = this.db.prepare('SELECT id FROM agent_pipelines WHERE slug = ?').get(slug) as { id: number } | undefined;
    if (row) this.db.prepare('UPDATE agent_pipelines SET name = ?, about = ?, steps = ? WHERE id = ?').run(`Цель: ${short}`, goal, JSON.stringify(all), row.id);
    else this.db.prepare('INSERT INTO agent_pipelines (slug, name, about, steps, sort) VALUES (?, ?, ?, ?, ?)').run(slug, `Цель: ${short}`, goal, JSON.stringify(all), max + 1);
    this.ownerDesk.decide('plan', 'fire', null, taskId, `Штаб: цель «${short}» → ${steps.length} стадий`);
    return this.startPipeline(slug, [goal, context].filter(Boolean).join('\n\n'));
  }

  private stageTask(runId: number, pipelineName: string, steps: { agent: string; title: string; brief: string }[], stage: number, input: string, previous: string): void {
    const st = steps[stage]!;
    const agent = this.db.prepare('SELECT id, name FROM agents WHERE slug = ?').get(st.agent) as { id: number; name: string } | undefined;
    if (!agent) throw new DeskError('NOT_FOUND', `в конвейере нет агента «${st.agent}»`);
    // the stage before is given whole; what the ones before it found, in short: a judge at the third stage was asked to
    // weigh a report nobody had shown him (24.12). Llivel's summary reads all of them from the base itself
    const earlier =
      stage > 1 && st.agent !== 'llivel'
        ? (this.db.prepare("SELECT stage, title, result FROM agent_tasks WHERE run_id = ? AND stage < ? AND result != '' ORDER BY stage, id").all(runId, stage - 1) as { stage: number; title: string; result: string }[])
            .map((r) => `Результат стадии ${r.stage + 1} («${r.title}»):\n${truncate(r.result.trim(), 2500)}`)
            .join('\n\n')
        : '';
    const brief = [st.brief, input && `Вход конвейера: ${input}`, earlier, previous && `Результат предыдущей стадии:\n${previous.slice(0, 3500)}`, `(конвейер «${pipelineName}», стадия ${stage + 1} из ${steps.length}, запуск #${runId})`].filter(Boolean).join('\n\n');
    const now = nowIso(this.deps.clock);
    const id = Number(
      this.db.prepare('INSERT INTO agent_tasks (agent_id, title, brief, status, created_at, updated_at, run_id, stage) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(agent.id, st.title, brief, 'queued', now, now, runId, stage).lastInsertRowid,
    );
    this.event(agent.id, id, 'start', `конвейер «${pipelineName}»: стадия ${stage + 1} из ${steps.length}`, null);
  }

  /** A finished (or waiting-for-a-human) stage hands its result to the next one; the last stage closes the run. */
  advancePipeline(taskId: number): void {
    const t = this.db.prepare('SELECT run_id, stage, result, status FROM agent_tasks WHERE id = ?').get(taskId) as { run_id: number | null; stage: number; result: string; status: string } | undefined;
    if (!t || t.run_id === null) return;
    const run = this.db.prepare('SELECT r.id, r.input, p.slug, p.name, p.steps FROM agent_runs r JOIN agent_pipelines p ON p.id = r.pipeline_id WHERE r.id = ?').get(t.run_id) as { id: number; input: string; slug: string; name: string; steps: string } | undefined;
    if (!run) return;
    const steps = JSON.parse(run.steps) as { agent: string; title: string; brief: string }[];
    const now = nowIso(this.deps.clock);
    if (t.status === 'failed') {
      this.db.prepare("UPDATE agent_runs SET status = 'failed', updated_at = ? WHERE id = ?").run(now, run.id);
      return;
    }
    if (t.stage + 1 >= steps.length) {
      // the stages ran; whether the goal is reached is the summary's to say (goal-verdict.ts)
      const end = run.slug.startsWith('goal-') ? goalVerdict(t.result) : null;
      this.db.prepare("UPDATE agent_runs SET status = 'done', verdict = ?, updated_at = ? WHERE id = ?").run(end?.verdict ?? '', now, run.id);
      if (end) this.ownerDesk.decide('plan', 'fire', null, taskId, truncate(`${run.name}: ${VERDICT_TEXT[end.verdict]}${end.why ? ` — ${end.why}` : ''}`, 300));
      return;
    }
    const already = this.db.prepare('SELECT 1 FROM agent_tasks WHERE run_id = ? AND stage = ?').get(run.id, t.stage + 1);
    if (!already) this.stageTask(run.id, run.name, steps, t.stage + 1, run.input, t.result);
    this.db.prepare('UPDATE agent_runs SET updated_at = ? WHERE id = ?').run(now, run.id);
  }

  /** Ids of queued tasks that belong to a running conveyor: they go first. */
  pipelineTaskIds(): Set<number> {
    return new Set((this.db.prepare("SELECT id FROM agent_tasks WHERE run_id IS NOT NULL AND status = 'queued'").all() as { id: number }[]).map((r) => r.id));
  }

  /** Every conveyor with the state of its latest run, taken from the real tasks (nothing animated for show). */
  pipelines(): { slug: string; name: string; about: string; runId: number | null; runStatus: string | null; verdict: GoalVerdict | null; stages: PipelineStageState[] }[] {
    const all = this.db.prepare('SELECT id, slug, name, about, steps FROM agent_pipelines ORDER BY sort, id').all() as { id: number; slug: string; name: string; about: string; steps: string }[];
    // the fixed conveyors, and only the three latest goals of the headquarters
    const goals = all.filter((p) => p.slug.startsWith('goal-')).slice(-3);
    const rows = [...all.filter((p) => !p.slug.startsWith('goal-')), ...goals];
    return rows.map((p) => {
      const steps = JSON.parse(p.steps) as { agent: string; title: string }[];
      const run = this.db.prepare('SELECT id, status, verdict FROM agent_runs WHERE pipeline_id = ? ORDER BY id DESC LIMIT 1').get(p.id) as { id: number; status: string; verdict: string } | undefined;
      const tasks = run ? (this.db.prepare('SELECT id, stage, status FROM agent_tasks WHERE run_id = ?').all(run.id) as { id: number; stage: number; status: AgentTaskStatus }[]) : [];
      const names = new Map((this.db.prepare('SELECT slug, name FROM agents').all() as { slug: string; name: string }[]).map((a) => [a.slug, a.name]));
      return {
        slug: p.slug,
        name: p.name,
        about: p.about,
        runId: run?.id ?? null,
        runStatus: run?.status ?? null,
        verdict: GOAL_VERDICTS.find((v) => v === run?.verdict) ?? null,
        stages: steps.map((st, i) => {
          const task = tasks.find((x) => x.stage === i);
          return { agent: st.agent, agentName: names.get(st.agent) ?? st.agent, title: st.title, taskId: task?.id ?? null, status: task?.status ?? 'pending' };
        }),
      };
    });
  }

  /** A line for the task's conversation: into the saved checkpoint when there is one, into its brief otherwise. */
  addToConversation(taskId: number, text: string): void {
    const saved = this.checkpoint(taskId);
    if (saved) {
      try {
        const cp = JSON.parse(saved) as { messages?: { role: string; content: string }[] };
        if (Array.isArray(cp.messages)) {
          cp.messages.push({ role: 'user', content: text });
          this.saveCheckpoint(taskId, JSON.stringify(cp));
          return;
        }
      } catch {
        /* a broken checkpoint: the brief takes it */
      }
    }
    const task = this.task(taskId);
    this.db.prepare('UPDATE agent_tasks SET brief = ? WHERE id = ?').run(`${task.brief}\n\n${text}`.trim(), taskId);
  }

  /**
   * A word to a task while it runs (StarNet steer-buffer): a running task takes it at its next step; a task that has
   * not started yet or waits gets it in its brief. A finished task takes nothing.
   */
  steer(taskId: number, text: string): { live: boolean } {
    const task = this.task(taskId);
    const note = text.replace(/\s+/g, ' ').trim().slice(0, 2000);
    if (!note) throw new DeskError('VALIDATION', 'пустая подсказка');
    if (task.status === 'done' || task.status === 'failed') throw new DeskError('CONFLICT', 'задача уже закончена: поставь новую');
    if (task.status === 'running') {
      const key = `steer:${taskId}`;
      const list = JSON.parse(this.meta(key) || '[]') as string[];
      list.push(note);
      this.setMeta(key, JSON.stringify(list.slice(-5)));
      this.appendLog(taskId, `Lelouch дописал по ходу: ${note}`, 'say');
      return { live: true };
    }
    this.addToConversation(taskId, `Lelouch дописал к задаче: ${note}`);
    this.appendLog(taskId, `Lelouch дописал к задаче: ${note}`, 'say');
    return { live: false };
  }

  /** The words written to a running task since its last step (and forgets them). */
  drainSteer(taskId: number): string[] {
    const key = `steer:${taskId}`;
    const list = JSON.parse(this.meta(key) || '[]') as string[];
    if (list.length) this.setMeta(key, '');
    return list;
  }

  /** Which engine the agent likes best (0 = the usual order). The rest stay as fallback. */
  setPrefer(id: number, slot: number): AgentInfo {
    this.agent(id);
    this.db.prepare('UPDATE agents SET prefer_slot = ? WHERE id = ?').run(slot, id);
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
    return this.agent(id);
  }

  /** Edits an agent's goal and rules by hand (or restores the built-in text). Takes effect on its next run, no restart. */
  tune(id: number, goal: string, rules: string, reset: boolean): AgentInfo {
    const agent = this.agent(id);
    const stock = ROSTER.find((r) => r.slug === agent.slug);
    if (reset || !stock) {
      this.db.prepare('DELETE FROM agent_overrides WHERE slug = ?').run(agent.slug);
      if (stock) this.db.prepare('UPDATE agents SET goal = ?, rules = ? WHERE id = ?').run(stock.goal, stock.rules, id);
    } else {
      this.db.prepare('INSERT INTO agent_overrides (slug, goal, rules) VALUES (?, ?, ?) ON CONFLICT(slug) DO UPDATE SET goal = excluded.goal, rules = excluded.rules').run(agent.slug, goal, rules);
      this.db.prepare('UPDATE agents SET goal = ?, rules = ? WHERE id = ?').run(goal, rules, id);
    }
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
    return this.agent(id);
  }

  meta(key: string): string | null {
    return (this.db.prepare('SELECT value FROM agent_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO agent_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  /** What this agent and its neighbours did lately: the hand-over note an engine gets when another one ran out. */
  recent(agentId: number, limit = 3): { title: string; result: string }[] {
    return this.db
      .prepare("SELECT title, result FROM agent_tasks WHERE agent_id = ? AND status IN ('done', 'waiting') AND result != '' ORDER BY updated_at DESC, id DESC LIMIT ?")
      .all(agentId, limit) as { title: string; result: string }[];
  }

  nextQueued(): AgentTask | null {
    const row = this.db.prepare(`${TASK_SQL} WHERE t.status = 'queued' ORDER BY t.id LIMIT 1`).get() as TaskRow | undefined;
    return row ? toTask(row) : null;
  }

  runningCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM agent_tasks WHERE status = 'running'").get() as { n: number }).n;
  }

  /** One line into the task log and the live feed; the UI refreshes at once. */
  appendLog(id: number, line: string, kind = 'step', peerId: number | null = null, meta: TraceMeta | null = null): void {
    this.db.prepare('UPDATE agent_tasks SET log = log || ? WHERE id = ?').run(`${line}
`, id);
    const row = this.db.prepare('SELECT agent_id FROM agent_tasks WHERE id = ?').get(id) as { agent_id: number } | undefined;
    if (row) this.event(row.agent_id, id, kind, line, peerId, meta);
  }

  event(agentId: number, taskId: number | null, kind: string, text: string, peerId: number | null = null, meta: TraceMeta | null = null): void {
    this.db
      .prepare('INSERT INTO agent_events (task_id, agent_id, peer_id, kind, text, created_at, meta) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(taskId, agentId, peerId, kind, text.slice(0, 1200), nowIso(this.deps.clock), meta ? packMeta(meta) : null);
    this.db.prepare('DELETE FROM agent_events WHERE id < (SELECT MAX(id) FROM agent_events) - 2000').run();
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
  }

  feed(limit: number, agentId?: number): AgentEvent[] {
    const sql = `SELECT e.*, a.name AS agent_name, p.name AS peer_name FROM agent_events e JOIN agents a ON a.id = e.agent_id LEFT JOIN agents p ON p.id = e.peer_id`;
    const rows = (agentId ? this.db.prepare(`${sql} WHERE e.agent_id = ? OR e.peer_id = ? ORDER BY e.id DESC LIMIT ?`).all(agentId, agentId, limit) : this.db.prepare(`${sql} ORDER BY e.id DESC LIMIT ?`).all(limit)) as {
      id: number; task_id: number | null; agent_id: number; peer_id: number | null; kind: string; text: string; created_at: string; agent_name: string; peer_name: string | null; meta: string | null;
    }[];
    return rows.map(eventOf);
  }

  /** One task's steps, oldest first: the journal under the task card. */
  trace(taskId: number): AgentEvent[] {
    const rows = this.db
      .prepare('SELECT e.*, a.name AS agent_name, p.name AS peer_name FROM agent_events e JOIN agents a ON a.id = e.agent_id LEFT JOIN agents p ON p.id = e.peer_id WHERE e.task_id = ? ORDER BY e.id LIMIT 400')
      .all(taskId) as EventRow[];
    return rows.map(eventOf);
  }

  setTaskState(id: number, status: AgentTaskStatus, result: string): void {
    this.db.prepare('UPDATE agent_tasks SET status = ?, result = ?, updated_at = ? WHERE id = ?').run(status, result, nowIso(this.deps.clock), id);
    if (status === 'done' || status === 'waiting' || status === 'failed') {
      this.db.prepare("UPDATE agent_tasks SET checkpoint = '' WHERE id = ?").run(id);
      this.advancePipeline(id);
    }
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
  }

  /** Each agent's light over the last week: results that reached the world, against reports that went nowhere. */
  galaxy(): Galaxy {
    const since = new Date(this.deps.clock.now().getTime() - 7 * 86_400_000).toISOString();
    const has = (t: string) => Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t));
    const count = (sql: string, ...args: unknown[]) => (this.db.prepare(sql).get(...args) as { n: number | null }).n ?? 0;
    const agents = this.db.prepare('SELECT id FROM agents ORDER BY sort, id').all() as { id: number }[];
    const stars = agents.map(({ id }) => {
      const t = this.db.prepare("SELECT SUM(status = 'done') AS done, SUM(status = 'failed') AS failed FROM agent_tasks WHERE agent_id = ? AND updated_at >= ?").get(id, since) as { done: number | null; failed: number | null };
      const last = this.db.prepare('SELECT title, updated_at FROM agent_tasks WHERE agent_id = ? ORDER BY updated_at DESC LIMIT 1').get(id) as { title: string; updated_at: string } | undefined;
      const deeds = (this.db.prepare('SELECT reason FROM agent_xp WHERE agent_id = ? AND delta > 0 AND at >= ? ORDER BY at DESC LIMIT 4').all(id, since) as { reason: string }[]).map((r) => r.reason);
      return {
        id,
        light: count('SELECT SUM(delta) AS n FROM agent_xp WHERE agent_id = ? AND delta > 0 AND at >= ?', id, since),
        done: t.done ?? 0,
        failed: t.failed ?? 0,
        lastAt: last?.updated_at ?? null,
        lastTitle: last?.title ?? '',
        deeds,
      };
    });
    const sinceDay = since.slice(0, 10);
    return {
      stars,
      totals: {
        light: stars.reduce((n, s) => n + s.light, 0),
        done: stars.reduce((n, s) => n + s.done, 0),
        waitingYes: count(`SELECT COUNT(*) AS n FROM agent_tasks t WHERE ${OWNER_WAITS}`) + standingLetters(this.db).size + (has('altar_items') ? count("SELECT COUNT(*) AS n FROM altar_items WHERE status = 'waiting'") : 0),
        sent: has('outreach_log') ? count('SELECT COUNT(*) AS n FROM outreach_log WHERE sent_at >= ?', since) : 0,
        companies: has('fo_prospects') ? count('SELECT COUNT(*) AS n FROM fo_prospects WHERE created_at >= ?', since) : 0,
        offers: has('bids') ? count('SELECT COUNT(*) AS n FROM bids WHERE sent_on >= ?', sinceDay) : 0,
      },
    };
  }

  overview(): AgentInfo[] {
    return (this.db.prepare(`${AGENT_SQL} ORDER BY a.sort, a.id`).all() as AgentRow[]).map(toAgent);
  }

  /** One agent by its slug: the whole card list was read for it, every mailbox at every look (87 000 times in ten hours). */
  bySlug(slug: string): AgentInfo | undefined {
    const row = this.db.prepare(`${AGENT_SQL} WHERE a.slug = ?`).get(slug) as AgentRow | undefined;
    return row && toAgent(row);
  }

  /** Who runs this agent in the shared team ('' = the main computer). */
  ownerOf(agentId: number): string {
    const row = this.db.prepare('SELECT owner FROM agents WHERE id = ?').get(agentId) as { owner: string } | undefined;
    return row?.owner ?? '';
  }

  setOwner(agentId: number, owner: string): void {
    this.db.prepare('UPDATE agents SET owner = ? WHERE id = ?').run(owner.trim().toLowerCase(), agentId);
  }

  /**
   * Takes a queued task for this computer. The update succeeds for one computer only, so in the shared team two
   * Claude never start the same task; a computer may take back a task it claimed before (after a restart).
   */
  claim(taskId: number, by: string): boolean {
    const r = this.db.prepare("UPDATE agent_tasks SET claimed_by = ? WHERE id = ? AND status = 'queued' AND (claimed_by = '' OR claimed_by = ?)").run(by, taskId, by);
    return r.changes === 1;
  }

  agent(id: number): AgentInfo {
    const row = this.db.prepare(`${AGENT_SQL} WHERE a.id = ?`).get(id) as AgentRow | undefined;
    if (!row) throw new DeskError('NOT_FOUND', `agent #${id} not found`);
    return toAgent(row);
  }

  detail(id: number): AgentDetail {
    const tasks = this.db.prepare(`${TASK_SQL} WHERE t.agent_id = ? ORDER BY t.id DESC LIMIT 100`).all(id) as TaskRow[];
    const feedback = this.db.prepare('SELECT * FROM agent_feedback WHERE agent_id = ? ORDER BY id DESC LIMIT 100').all(id) as FeedbackRow[];
    return { agent: this.agent(id), tasks: tasks.map(toTask), feedback: feedback.map(toFeedback) };
  }

  tasks(status?: AgentTaskStatus): AgentTask[] {
    const rows = status
      ? (this.db.prepare(`${TASK_SQL} WHERE t.status = ? ORDER BY t.updated_at DESC, t.id DESC LIMIT 300`).all(status) as TaskRow[])
      : (this.db.prepare(`${TASK_SQL} ORDER BY t.updated_at DESC, t.id DESC LIMIT 300`).all() as TaskRow[]);
    return rows.map(toTask);
  }

  task(id: number): AgentTask {
    const row = this.db.prepare(`${TASK_SQL} WHERE t.id = ?`).get(id) as TaskRow | undefined;
    if (!row) throw new DeskError('NOT_FOUND', `task #${id} not found`);
    return toTask(row);
  }

  /**
   * A new task. `duty` = the office's own clock gives it (the next letters, the morning circle, a rhythm): it is work, not
   * an idea, and a remark on its last result is a lesson, never a ban. One «плохо» on one letter once stopped the US
   * writer for two weeks: every three hours it was answered «you rejected this already» (16.12).
   */
  createTask(agentId: number, title: string, brief: string, opts: { kind?: string; origin?: string; duty?: boolean } = {}): AgentTask {
    const agent = this.agent(agentId);
    // «dismiss denylists the fingerprint» (StarNet scout): an idea you rejected within two weeks is not made again
    const again = opts.duty ? null : this.rejectedTwin(agentId, title);
    if (again) {
      this.event(agentId, again.id, 'note', `не повторяю: «${title.slice(0, 60)}» ты уже отклонял`, null);
      return again;
    }
    const now = nowIso(this.deps.clock);
    const id = Number(
      this.db
        .prepare('INSERT INTO agent_tasks (agent_id, title, brief, status, created_at, updated_at, kind, origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(agentId, title, brief, 'queued', now, now, opts.kind ?? '', opts.origin ?? '').lastInsertRowid,
    );
    this.deps.activity.add('agents', 'agent.task', { title, agent: agent.name }, id);
    return this.task(id);
  }

  /** A task of this agent with the same title that got a «bad» verdict in the last 14 days. */
  private rejectedTwin(agentId: number, title: string): AgentTask | null {
    const norm = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const since = new Date(Date.parse(nowIso(this.deps.clock)) - 14 * 86_400_000).toISOString();
    const rows = this.db
      .prepare(`${TASK_SQL} WHERE t.agent_id = ? AND t.id IN (SELECT fb.task_id FROM agent_feedback fb WHERE fb.agent_id = ? AND ${OWNER_BAD('fb')} AND fb.task_id IS NOT NULL AND fb.created_at >= ?)`)
      .all(agentId, agentId, since) as TaskRow[];
    const want = norm(title);
    const hit = rows.find((r) => norm(r.title) === want);
    return hit ? toTask(hit) : null;
  }

  /** A real result of the world adds (or takes) experience; one reward per event key. */
  addXp(agentId: number, delta: number, reason: string, key: string): void {
    this.db.prepare('INSERT OR IGNORE INTO agent_xp (agent_id, delta, reason, ekey, at) VALUES (?, ?, ?, ?, ?)').run(agentId, delta, reason, key, nowIso(this.deps.clock));
  }

  /** The owner opens a layer by hand (null takes the permit back); what was earned stays. */
  setGrant(agentId: number, layer: number | null): AgentInfo {
    this.agent(agentId);
    if (layer === null) this.db.prepare('DELETE FROM agent_grants WHERE agent_id = ?').run(agentId);
    else this.db.prepare('INSERT INTO agent_grants (agent_id, layer, at) VALUES (?, ?, ?) ON CONFLICT(agent_id) DO UPDATE SET layer = excluded.layer, at = excluded.at').run(agentId, layer, nowIso(this.deps.clock));
    return this.agent(agentId);
  }

  /** How many times the office has started this agent by itself today. */
  runsToday(agentId: number): number {
    const day = toDayKey(this.deps.clock.now());
    return (this.db.prepare("SELECT COUNT(*) AS n FROM agent_decisions WHERE agent_id = ? AND kind = 'fire' AND substr(at, 1, 10) = ?").get(agentId, day) as { n: number }).n;
  }

  /** Cancels a task that is not running: it disappears from the board (its events go with it); the conveyor it belonged to stops. */
  removeTask(id: number): { removed: boolean } {
    const current = this.task(id);
    if (current.status === 'running') throw new DeskError('CONFLICT', 'задача сейчас в работе: дождись конца');
    const run = this.db.prepare('SELECT run_id FROM agent_tasks WHERE id = ?').get(id) as { run_id: number | null } | undefined;
    this.db.prepare('DELETE FROM agent_tasks WHERE id = ?').run(id);
    if (run?.run_id) this.db.prepare("UPDATE agent_runs SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'running'").run(nowIso(this.deps.clock), run.run_id);
    this.deps.activity.add('agents', 'task.cancel', { title: current.title }, id);
    return { removed: true };
  }

  setTask(id: number, status: AgentTaskStatus, result?: string): AgentTask {
    const current = this.task(id);
    const agent = this.agent(current.agentId);
    // what an outbound agent makes leaves the building: it must pass through «ждёт да» before it can be «готово»
    if (status === 'done' && agent.outbound && current.status !== 'waiting' && current.status !== 'done') {
      throw new DeskError('CONFLICT', `${agent.name}: результат уходит наружу — сначала «ждёт да», потом подтверждение`);
    }
    this.db
      .prepare('UPDATE agent_tasks SET status = ?, result = ?, updated_at = ? WHERE id = ?')
      .run(status, result ?? current.result, nowIso(this.deps.clock), id);
    return this.task(id);
  }

  addFeedback(agentId: number, taskId: number | undefined, verdict: 'good' | 'bad', note: string): AgentFeedback {
    this.agent(agentId);
    const id = Number(
      this.db
        .prepare('INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(agentId, taskId ?? null, verdict, note, nowIso(this.deps.clock)).lastInsertRowid,
    );
    return toFeedback(this.db.prepare('SELECT * FROM agent_feedback WHERE id = ?').get(id) as FeedbackRow);
  }

  /** The prompt for Claude Code: role + rules + what the human already corrected + the task itself. */
  /**
   * The agent's system card. `bare` (the habitat's agent exam) leaves out everything the agent LEARNED — the
   * owner's corrections and praise, the habitat's rules, its «сейчас», the approved samples and its recent work — and
   * keeps what it was GIVEN: role, goal, rules, tools, playbooks and materials. The exam compares the two.
   * `lean` is the card for one letter: who it is, its rules, what was corrected after the rules were last rewritten. Its
   * past letters, its numbers and the general playbook are left out: the writer copied them, and they cost more
   * than the letter (17 thousand tokens each).
   */
  brief(agentId: number, taskId?: number, readFile?: (rel: string) => string | null, opts: { bare?: boolean; lean?: boolean; omit?: string[] } = {}): string {
    const agent = this.agent(agentId);
    const bare = opts.bare === true;
    const lean = opts.lean === true;
    const stock = ROSTER.find((r) => r.slug === agent.slug);
    const notes = (verdict: 'bad' | 'good', limit: number): FeedbackRow[] =>
      bare ? [] : (this.db.prepare('SELECT * FROM agent_feedback WHERE agent_id = ? AND verdict = ? AND created_at >= ? ORDER BY id DESC LIMIT ?').all(agentId, verdict, (lean && stock?.revised) || '', limit) as FeedbackRow[]);
    const bad = notes('bad', 12);
    const good = notes('good', 4);
    const parts: string[] = [
      `Ты — «${agent.name}», отдел «${agent.department}» в системе S3X REVERSE.`,
      `Роль: ${agent.role}`,
    ];
    if (agent.goal) parts.push(`Цель: ${agent.goal}`);
    if (agent.rules) parts.push(`Правила: ${agent.rules}`);
    if (agent.tools.length) parts.push(`Инструменты: ${agent.tools.join(', ')}`);
    if (agent.skills.length) parts.push(`Навыки: ${agent.skills.join(', ')}`);
    if (agent.scope === 'client') parts.push('Граница: это клиентская/демо работа. Лор, имена моделей и сигилы S.3.X. в неё не переносить и на них не ссылаться.');
    if (agent.scope === 'brand') parts.push('Граница: это мир бренда S.3.X. Данные клиентов и их проекты сюда не приносить.');
    if (agent.outbound) parts.push('Всё, что покидает систему (письма, посты), — только черновик. Финальное «да» даёт Lelouch.');
    const lesson = (note: string) => supersededLesson(agent.slug, note);
    // the night's memory (cardinal/memory-sleep.ts): repeats folded, the forgotten back; then what was said since
    const corrections = bare ? [] : correctionsBlock(this.db, agentId, !lean && this.deps.settings.get().reverse.mechanics.sleepMemory, bad, lesson);
    if (corrections.length) parts.push(`Ошибки, которые тебе уже указывали (не повторять):\n${corrections.map((c) => `- ${c}`).join('\n')}`);
    if (good.length) parts.push(`Что получилось хорошо (держать планку):\n${good.map((f) => `- ${lesson(f.note)}`).join('\n')}`);
    // the rules the system learned by itself (habitat): proven ones, and the ones on trial that the guard is watching
    if (!bare && hasTable(this.db, 'habitat_rules')) {
      const learned = this.db
        // the owner's approved lesson is already among the corrections above (agent_feedback): not told twice
        .prepare(
          `SELECT r.text, r.status FROM habitat_rules r WHERE r.agent_id = ? AND r.status IN ('proven', 'trial')
             AND NOT EXISTS (SELECT 1 FROM agent_proposals p JOIN agent_feedback f ON f.agent_id = r.agent_id AND f.note = p.brief WHERE p.id = r.proposal_id)
           ORDER BY (r.status = 'proven') DESC, r.id DESC LIMIT 10`,
        )
        .all(agentId) as { text: string; status: string }[];
      const proven = learned.filter((r) => r.status === 'proven');
      const trial = learned.filter((r) => r.status === 'trial');
      if (proven.length) parts.push(`Правила, которые система выучила на твоих прошлых задачах (их приняли два ключа проверки, проба подтвердила):\n${proven.map((r) => `- ${r.text}`).join('\n')}`);
      if (trial.length) parts.push(`Новые правила на пробе (держись их; система смотрит, помогают ли они):\n${trial.map((r) => `- ${r.text}`).join('\n')}`);
    }
    // the agent's book of moves (habitat/skills.ts): the praised lines that fit this task, counted per task
    if (!bare && !lean && this.deps.settings.get().reverse.mechanics.skillBook) {
      const taskFor = taskId !== undefined ? (() => { const t = this.task(taskId); return `${t.title} ${t.brief}`; })() : '';
      const lines = pickSkills(this.db, agentId, taskFor, good.map((f) => f.note));
      if (lines.length) {
        parts.push(`Приёмы из твоих удачных задач, которые подходят к этой (в скобках — сколько раз помогли и мешали):\n${lines.map((s) => `- ${s.text} (+${s.helpful}/−${s.harmful})`).join('\n')}`);
        if (taskId !== undefined) noteSkillUses(this.db, taskId, lines);
      }
    }
    // the agent's «сейчас» from the records (agent-now.ts): its numbers, what was caught, its rules and open questions
    const nowCard = bare || lean ? '' : agentNow(this.db, agentId, this.deps.clock.now());
    if (nowCard) parts.push(nowCard);
    // the work itself the owner rated good: the level, the tone and the length to keep; its facts belong to its own task
    const samples = (lean ? [] : good)
      .filter((f) => f.task_id !== null)
      .slice(0, 2)
      .map((f) => this.db.prepare("SELECT title, result FROM agent_tasks WHERE id = ? AND result <> ''").get(f.task_id) as { title: string; result: string } | undefined)
      .filter((t): t is { title: string; result: string } => !!t);
    if (samples.length)
      parts.push(
        `Образцы работы, которую Lelouch одобрил (держи тот же уровень, тон и длину; факты из них не переносить):\n${samples.map((t) => `«${t.title}»:\n${t.result.slice(0, 600)}${t.result.length > 600 ? '…' : ''}`).join('\n\n')}`,
      );
    const taskText = taskId !== undefined ? (() => { const t = this.task(taskId); return `${t.title} ${t.brief}`; })() : '';
    for (const p of lean ? [] : pickPlaybooks(stock?.playbooks ?? [], taskText)) parts.push(`Плейбук «${p.name}» (рабочий метод):\n${p.text}`);
    const recent = bare || lean ? [] : this.recent(agentId);
    if (recent.length) parts.push('Недавно сделано (продолжай с того же места, не повторяй):\n' + recent.map((r) => `- ${r.title}: ${r.result.slice(0, 250)}`).join('\n'));
    if (readFile) {
      for (const rel of agent.files) {
        const text = readFile(rel);
        if (text) parts.push(`Материал «${rel}»:\n${text.slice(0, 2500)}`);
      }
    }
    // the commander's intent (intent.ts): why, the sign of done, the line not to cross — read from the task's own text
    const intentOn = this.deps.settings.get().reverse.mechanics.intent;
    let intent: Intent | null = null;
    if (taskId !== undefined && !lean) {
      const task = this.task(taskId);
      if (intentOn) {
        intent = intentOf(task.brief);
        parts.push(intentBlock(intent));
      }
      parts.push(`Задача: ${task.title}`);
      if (task.brief) parts.push(`Подробности: ${task.brief}`);
    }
    // the letter's own ask says how it ends; a report after it went into the letter
    if (!lean) parts.push(intentOn ? closingLine(intent) : 'В конце: что сделано, что осталось, что ждёт решения человека.');
    const text = parts.join('\n\n');
    // a rule's test (habitat/rule-tests.ts) needs the same card without one rule: every line that carries it goes
    const omit = (opts.omit ?? []).map((o) => o.replace(/\s+/g, ' ').trim().slice(0, 60)).filter((o) => o.length >= 15);
    if (!omit.length) return text;
    return text
      .split('\n')
      .filter((l) => !omit.some((o) => l.replace(/\s+/g, ' ').includes(o)))
      .join('\n');
  }
}
