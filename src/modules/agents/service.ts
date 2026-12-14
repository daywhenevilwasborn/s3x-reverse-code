import { awaySections, awayText, type AwaySection, type BrokenJob } from './away';
import { FixPricesSchema } from '@shared/settings';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import { hasTable } from '@main/db/util';
import { toDayKey, ownerHour } from '@shared/dates';
import type { AppContext } from '@main/core/context';
import type { Galaxy, AgentDecision, AgentProposal, AgentDetail, AgentEngine, AgentEvent, AgentFeedback, AgentInfo, AgentTask, AgentTaskStatus, Department, TraceMeta } from './contract';
import { eventOf, packMeta, type EventRow } from './trace';
import { pickPlaybooks } from './playbooks';
import { FOLLOW_UP_TASKS, INITIAL_TASKS, PIPELINES, ROSTER } from './roster';
import { asMailbox, isWriter, mailboxOfWriter } from './outbox-types';
import { seriesKey } from './stall';
import { passwordReadable } from './mail-reach';
import { backfillEngines, kindOf, ledger as ledgerOf, type LedgerRow, type WorkKind } from './dispatch';
import { Archive } from './archive';
import { QUEST_BRIEF, TERMINAL_QUEST } from './system-learning';
import { queueQuestionScout } from './questions';
import { OWNER_BAD } from './owner-bad';
import { agentNow } from './agent-now';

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

interface EngineRow {
  slot: number;
  name: string;
  base_url: string;
  model: string;
  priority: number;
  enabled: number;
  cooldown_until: string | null;
  last_error: string;
  ok_count: number;
  fail_count: number;
  req_cap: number;
  token_cap: number;
  day_key: string;
  day_req: number;
  day_tokens: number;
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
 * A lesson the owner's later decision overturned, marked where the writer reads it. 16.11 the US writers learned «the
 * portfolio link in EVERY letter»; 01.12 a test in Lelouch's Gmail showed that link sends the letter to Spam, so the
 * first US letter carries no link. The old lessons stay in the history, their copy in the brief says they are void.
 */
export function supersededLesson(slug: string, note: string): string {
  if (!/^letters(?:-us\d)?$/.test(slug)) return note;
  if (!/портфолио|portfolio|pages\.dev/i.test(note)) return note;
  return `${note} [ОТМЕНЕНО 01.12 в части ссылки: в первом письме США ссылок больше нет никаких (с ссылкой madetobetouched.pages.dev Gmail кладёт письмо в Спам), работы показываем в ответе]`;
}

type Deps = Pick<AppContext, 'db' | 'clock' | 'activity' | 'events' | 'secrets'>;

export class AgentsService {
  constructor(private readonly deps: Deps) {}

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
    this.seedEngines();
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

  /**
   * The factory's own day: once a day (from 08:00, only while autorun is on) the routine jobs are queued by themselves —
   * morning summary, engine report, the project checks and letters for the next leads.
   */
  /** The brief of the weekly market check: our current prices and where to compare them. */
  marketBrief(): string {
    let prices = FixPricesSchema.parse({});
    try {
      const raw = (this.db.prepare("SELECT value FROM settings WHERE key = 'outreach'").get() as { value: string } | undefined)?.value;
      if (raw) prices = FixPricesSchema.parse((JSON.parse(raw) as { fixPrices?: unknown }).fixPrices ?? {});
    } catch {
      /* defaults */
    }
    const line = (r: 'us' | 'pl', cur: string) => Object.entries(prices[r]).map(([k, v]) => `${k} ${r === 'us' ? '$' : ''}${v}${cur}`).join(', ');
    return [
      `Наш прайс починок. США: ${line('us', '')}. Польша: ${line('pl', ' zł')}.`,
      'Сверь с открытым рынком: Fiverr (поиск гигов «fix SSL», «add booking to website», «online ordering setup», «mobile responsive fix»), Upwork, Useme/Oferia (Польша), прайсы агентств и фрилансеров. На каждую позицию: 3–5 реальных цен со ссылками [n], медиана, где мы относительно рынка.',
      'Итог: таблица «позиция → рынок (мин/медиана/макс) → наша цена → совет (оставить / поднять / снизить, на сколько и почему)». Только то, что прочитано; чего не нашёл — «не проверено». Цены сам не меняй: решает Lelouch.',
    ].join('\n');
  }

  /**
   * a mailbox that is switched on, was checked and whose password this computer can read: only then is a writer's daily
   * letters task worth starting (a password saved on another computer reads back empty, nothing could go out: 09.12)
   */
  mailboxReady(id: string): boolean {
    const r = this.db.prepare("SELECT enabled, verified_at FROM agent_mailboxes WHERE id = ?").get(id) as { enabled: number; verified_at: string | null } | undefined;
    const box = asMailbox(id);
    return Boolean(r?.enabled && r.verified_at) && box !== null && passwordReadable(this.deps, box);
  }

  /**
   * The open result of the same recurring job that still waits for the owner (11.12, plan 04: «выход закрыт — вход
   * закрыт»). The script writer's weekly ideas waited unseen five Sundays in a row and a sixth was being written; a job
   * whose last result nobody looked at makes no new one until it is looked at. Letter writers are not held here: their
   * waiting tasks wait for letters, and the mailbox balance governs them.
   */
  waitingOfSeries(agentId: number, slug: string, title: string): number | null {
    if (isWriter(slug)) return null;
    const key = seriesKey({ agent: slug, title });
    const rows = this.db.prepare("SELECT id, title FROM agent_tasks WHERE agent_id = ? AND status = 'waiting' ORDER BY id DESC").all(agentId) as { id: number; title: string }[];
    return rows.find((r) => seriesKey({ agent: slug, title: r.title }) === key)?.id ?? null;
  }

  /**
   * Results that wait for the owner and will not be looked at any more (11.12, plan 04 «рецепты застоя»): of one recurring
   * job only the newest waits, the older ones are closed as replaced by it; a one-off result that waited two weeks is
   * closed for age. Each says so in its log; the result itself stays in the task. Letter writers are left to the outbox
   * (their tasks close themselves when their letters are decided). Returns how many were closed.
   */
  settleUnseen(now: Date): number {
    const rows = this.db
      .prepare("SELECT t.id, t.agent_id AS agentId, a.slug, t.title, t.updated_at AS at FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.status = 'waiting' ORDER BY t.id DESC")
      .all() as { id: number; agentId: number; slug: string; title: string; at: string }[];
    const newest = new Map<string, number>();
    const old = new Date(now.getTime() - 14 * 86_400_000).toISOString();
    let closed = 0;
    for (const r of rows) {
      if (isWriter(r.slug)) continue;
      const key = seriesKey({ agent: r.slug, title: r.title });
      const fresher = newest.get(key);
      if (fresher === undefined) newest.set(key, r.id);
      const why = fresher !== undefined ? `закрыта без просмотра: ту же работу сделала более свежая #${fresher}, она и ждёт тебя` : r.at < old ? 'закрыта за давностью: ждала тебя больше двух недель; результат остался в задаче' : '';
      if (!why) continue;
      try {
        this.appendLog(r.id, why, 'result');
        this.setTask(r.id, 'done');
        closed += 1;
      } catch {
        // gone meanwhile
      }
    }
    return closed;
  }

  dailyRoutines(): number {
    const now = this.deps.clock.now();
    const day = toDayKey(now);
    if (this.meta('autorun') !== '1' || ownerHour(now) < 8 || this.meta('routine_day') === day) return 0;
    const unseen = this.settleUnseen(now);
    if (unseen) this.decide('routine', 'skip', null, null, `закрыла неувиденные результаты: ${unseen} (от каждой работы ждёт одна, самая свежая; разовые старше двух недель — за давностью)`);
    const jobs: [string, string, string, WorkKind?][] = [
      ['dispatcher', 'Отчёт по движкам (ежедневно)', 'Состояние движков и бюджет на сегодня.'],
      ['qa', 'Прогнать typecheck и тесты (ежедневно)', 'run_check typecheck и test.'],
      ['llivel', 'Утренняя сводка по офису (ежедневно)', 'Что я заметила за сутки, где перекос, что сделала сама, что предлагаю; ниже счётчики офиса.'],
      ['ledger', 'Учёт отправок (ежедневно)', 'Сколько отправлено, лимиты, follow-up к сроку.'],
      ['hunter', 'Свежие заказы (ежедневно)', 'Новые заказы за сутки по оценке модуля «Заказы».'],
      ['market', 'Рынок: куда входить и что наблюдать дальше (ежедневно)', 'market_board: прочитай замеры. Итог: 3–5 ниш «входить» с цифрами, что изменилось (trend), и добавь market_add 10–15 новых узких фраз рядом с сильными нишами. Ничего не публиковать.'],
    ];
    // a writer whose mailbox is off writes nothing: its daily task only said so every morning (18.11)
    if (this.mailboxReady('pl')) jobs.push(['letters-pl', 'Письма трём следующим лидам Польши (ежедневно)', 'queue_leads language=pl, только приглашающие предложения. Ничего не отправлять.']);
    // the front office's auditor asks the assistants again once a week (Monday): who came into their answers, who fell out
    if (now.getDay() === 1) jobs.push(['fo-auditor', 'Ревизор ИИ: перепроверить рынки старше недели (еженедельно)', 'fo_ask по рынкам, где ответы старше 7 дней: кто появился, кто пропал.']);
    // demos change rarely: their review is weekly (Sunday), the tokens of the week go to letters and offers
    if (now.getDay() === 0) jobs.push(['demo-reviewer', 'Разобрать следующие три демо-сайта (еженедельно)', 'Следующие демо по кругу: проверка качества и метрики кода.']);
    // the market agent (decided 2026-11-03): every Monday our fix prices against the open market
    if (now.getDay() === 1) jobs.push(['scout', 'Рынок цен: сверка прайса починок (еженедельно)', this.marketBrief()]);
    if (now.getDay() === 0) {
      jobs.push(['memory', 'Память за неделю (еженедельно)', 'Что изменилось в хранилище за неделю.']);
      jobs.push(['scriptwriter', 'Идеи постов на неделю (еженедельно)', 'Три идеи для ТГК или рилс: одна строка хука и один смысл на каждую. Только черновик, без публикации.']);
    }
    if (now.getDay() === 0) jobs.push(['janitor', 'Уборка: что копится (еженедельно)', 'Счётчики и предложения, что почистить.']);
    // two of the silent agents get their week back (18.11): the code of REVERSE read for risky places on Thursday, and the
    // new interface work of recent.design gathered on Saturday for the day the look of REVERSE is taken up again
    if (now.getDay() === 4) jobs.push(['security', 'Аудит кода REVERSE по шаблонам риска (еженедельно)', 'Поиск мест риска в коде и оценка каждого: безопасно / проверить / риск.']);
    if (now.getDay() === 6) jobs.push(['curator', 'Референсы интерфейсов с recent.design (еженедельно)', 'Новые работы раздела Interface — в заметку системы.']);
    // S3X://SYSTEM learns by itself (10.12, plan 04): the scout every morning, the quests every Sunday (earlier when
    // knowledge piles up, system-learning.ts); «стоп саморазвитию» (meta selfdev = 0) holds only these, «Тишина» all
    if (this.meta('selfdev') !== '0') {
      // the scout runs by the Cardinal's map every few hours (main.ts scoutRhythm, 14.12), not once a morning
      if (now.getDay() === 0) jobs.push(['llivel', 'Квесты саморазвития (еженедельно)', QUEST_BRIEF, 'plan']);
    }
    let made = 0;
    const held: string[] = [];
    for (const [slug, title, brief, kind] of jobs) {
      const row = this.db.prepare('SELECT id, name FROM agents WHERE slug = ?').get(slug) as { id: number; name: string } | undefined;
      if (!row) continue;
      const waiting = this.waitingOfSeries(row.id, slug, title);
      if (waiting !== null) {
        held.push(`${row.name} (#${waiting})`);
        continue;
      }
      this.createTask(row.id, title, brief, kind ? { kind } : {});
      made += 1;
    }
    // the office checks itself twice a week (Monday, Thursday), not every day: the days are for work that brings something in
    const healthDay = now.getDay() === 1 || now.getDay() === 4;
    const healthAgents = new Set(['dogfood', 'auditor']);
    for (const r of this.db.prepare('SELECT r.agent_id AS agentId, r.title, r.brief, a.slug FROM agent_routines r JOIN agents a ON a.id = r.agent_id WHERE r.on_ = 1').all() as { agentId: number; title: string; brief: string; slug: string }[]) {
      if (healthAgents.has(r.slug)) continue; // the health conveyor already runs these two
      // a letter writer whose mailbox cannot send writes nothing: its own routine would only say so twice a day (09.12)
      const box = mailboxOfWriter(r.slug);
      if (box && !this.mailboxReady(box)) continue;
      const waiting = this.waitingOfSeries(r.agentId, r.slug, `${r.title} (ежедневно)`);
      if (waiting !== null) {
        held.push(`«${r.title}» (#${waiting})`);
        continue;
      }
      this.createTask(r.agentId, `${r.title} (ежедневно)`, r.brief);
      made += 1;
    }
    if (held.length) this.decide('routine', 'skip', null, null, `не ставлю, прошлый результат ещё ждёт тебя: ${held.join(', ')}`);
    // questions of the system left waiting (yesterday's cap, a broken chain) get the scout again (questions.ts)
    if (this.meta('selfdev') !== '0' && hasTable(this.db, 'system_questions') && queueQuestionScout(this.db, () => this.deps.clock.now(), this) !== null) made += 1;
    // the front office every day (18.11): new companies for the caller in Orlando and around, then the call briefs
    // the US letters conveyor writes for the first mailbox: while it is off, its run only reported «nothing to do» every day (18.11)
    const daily = healthDay ? ['health'] : [];
    if (this.mailboxReady('us')) daily.push('letters');
    if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fo_prospects'").get()) daily.push('frontoffice');
    for (const slug of daily) {
      this.startPipeline(slug, 'ежедневный запуск');
      made += 1;
    }
    if (now.getDay() === 1) {
      this.startPipeline('weekly', 'недельный круг');
      made += 1;
    }
    this.setMeta('routine_day', day);
    this.scout();
    this.decide('routine', 'fire', null, null, `дневной круг: поставила ${made} задач`);
    return made;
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

  /** S3X://SYSTEM's dispatcher (09.12): the kind of work a task is and where it came from (REVERSE or a terminal). */
  taskMeta(id: number): { kind: string; origin: string } {
    return (this.db.prepare('SELECT kind, origin FROM agent_tasks WHERE id = ?').get(id) as { kind: string; origin: string } | undefined) ?? { kind: '', origin: '' };
  }

  setKind(id: number, kind: string): void {
    this.db.prepare("UPDATE agent_tasks SET kind = ? WHERE id = ? AND kind = ''").run(kind, id);
  }

  /** The engine and model that gave a task's answer: the quality ledger reads it. */
  markEngine(id: number, slot: number, model: string): void {
    this.db.prepare('UPDATE agent_tasks SET engine_slot = ?, engine_model = ? WHERE id = ?').run(slot, model, id);
  }

  /** Opus answers of the Claude subscription engine today (the dispatcher keeps Opus for plans, a few a day). */
  opusToday(): number {
    return Number(this.meta(`cli.opus.${this.dayKey()}`) ?? 0) || 0;
  }

  countOpus(): void {
    this.setMeta(`cli.opus.${this.dayKey()}`, String(this.opusToday() + 1));
  }

  /** The quality ledger over the last `days`; the first call fills in who answered in the 14 days before it existed. */
  ledger(days = 14): LedgerRow[] {
    const now = this.deps.clock.now().getTime();
    if (this.meta('ledger.backfill') !== '1') {
      backfillEngines(this.db, new Date(now - 14 * 86_400_000).toISOString(), (t) =>
        kindOf({ title: t.title }, { slug: t.slug, department: t.department, outbound: t.outbound === 1 }, ROSTER.find((r) => r.slug === t.slug)),
      );
      this.setMeta('ledger.backfill', '1');
    }
    return ledgerOf((sql, params) => this.db.prepare(sql).all(...params), new Date(now - days * 86_400_000).toISOString());
  }

  /** "While you were away": what the office did since the person last looked. Null when there is nothing to tell. */
  away(broken: readonly BrokenJob[] = []): { since: string; done: number; waiting: number; failed: number; resumed: number; top: { agent: string; title: string; status: AgentTaskStatus }[]; sections: AwaySection[]; text: string } | null {
    const seen = this.meta('last_seen');
    if (!seen) {
      this.setMeta('last_seen', nowIso(this.deps.clock));
      return null;
    }
    const count = (sql: string): number => (this.db.prepare(sql).get(seen) as { n: number }).n;
    const done = count("SELECT COUNT(*) AS n FROM agent_tasks WHERE status = 'done' AND updated_at > ?");
    const waiting = (this.db.prepare("SELECT COUNT(*) AS n FROM agent_tasks WHERE status = 'waiting'").get() as { n: number }).n;
    const failed = count("SELECT COUNT(*) AS n FROM agent_tasks WHERE status = 'failed' AND updated_at > ?");
    const resumed = count("SELECT COUNT(*) AS n FROM agent_events WHERE kind = 'wait' AND text LIKE 'приложение было закрыто%' AND created_at > ?");
    // the rest of REVERSE (away.ts): calls, replies, letters, offers, the portfolio, orders, new leads, the Altar, broken jobs
    const sections = awaySections(this.db, seen, broken);
    if (done + failed + resumed === 0 && waiting === 0 && sections.length === 0) return null;
    const top = (this.db
      .prepare("SELECT a.name AS agent, t.title, t.status FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE (t.status IN ('done', 'failed') AND t.updated_at > ?) OR t.status = 'waiting' ORDER BY t.updated_at DESC LIMIT 8")
      .all(seen) as { agent: string; title: string; status: AgentTaskStatus }[]);
    return { since: seen, done, waiting, failed, resumed, top, sections, text: awayText({ since: seen, done, waiting, failed, sections }) };
  }

  markSeen(): void {
    this.setMeta('last_seen', nowIso(this.deps.clock));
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
   * with the previous result, and Лливель's summary at the end. Returns the run id.
   */
  startPlan(taskId: number, goal: string, steps: { agent: string; title: string; brief: string }[], context = ''): number {
    if (steps.length === 0) throw new DeskError('VALIDATION', 'в плане нет стадий');
    const slug = `goal-${taskId}`;
    const short = goal.length > 60 ? `${goal.slice(0, 59)}…` : goal;
    const all = [...steps, { agent: 'llivel', title: `Итог конвейера «Цель: ${short}»`, brief: 'Сведи результаты стадий в ответ на цель: что получилось, что ждёт «да», что дальше.' }];
    const max = (this.db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM agent_pipelines').get() as { m: number }).m;
    const row = this.db.prepare('SELECT id FROM agent_pipelines WHERE slug = ?').get(slug) as { id: number } | undefined;
    if (row) this.db.prepare('UPDATE agent_pipelines SET name = ?, about = ?, steps = ? WHERE id = ?').run(`Цель: ${short}`, goal, JSON.stringify(all), row.id);
    else this.db.prepare('INSERT INTO agent_pipelines (slug, name, about, steps, sort) VALUES (?, ?, ?, ?, ?)').run(slug, `Цель: ${short}`, goal, JSON.stringify(all), max + 1);
    this.decide('plan', 'fire', null, taskId, `Штаб: цель «${short}» → ${steps.length} стадий`);
    return this.startPipeline(slug, [goal, context].filter(Boolean).join('\n\n'));
  }

  private stageTask(runId: number, pipelineName: string, steps: { agent: string; title: string; brief: string }[], stage: number, input: string, previous: string): void {
    const st = steps[stage]!;
    const agent = this.db.prepare('SELECT id, name FROM agents WHERE slug = ?').get(st.agent) as { id: number; name: string } | undefined;
    if (!agent) throw new DeskError('NOT_FOUND', `в конвейере нет агента «${st.agent}»`);
    const brief = [st.brief, input && `Вход конвейера: ${input}`, previous && `Результат предыдущей стадии:\n${previous.slice(0, 3500)}`, `(конвейер «${pipelineName}», стадия ${stage + 1} из ${steps.length}, запуск #${runId})`].filter(Boolean).join('\n\n');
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
    const run = this.db.prepare('SELECT r.id, r.input, p.name, p.steps FROM agent_runs r JOIN agent_pipelines p ON p.id = r.pipeline_id WHERE r.id = ?').get(t.run_id) as { id: number; input: string; name: string; steps: string } | undefined;
    if (!run) return;
    const steps = JSON.parse(run.steps) as { agent: string; title: string; brief: string }[];
    const now = nowIso(this.deps.clock);
    if (t.status === 'failed') {
      this.db.prepare("UPDATE agent_runs SET status = 'failed', updated_at = ? WHERE id = ?").run(now, run.id);
      return;
    }
    if (t.stage + 1 >= steps.length) {
      this.db.prepare("UPDATE agent_runs SET status = 'done', updated_at = ? WHERE id = ?").run(now, run.id);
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
  pipelines(): { slug: string; name: string; about: string; runId: number | null; runStatus: string | null; stages: PipelineStageState[] }[] {
    const all = this.db.prepare('SELECT id, slug, name, about, steps FROM agent_pipelines ORDER BY sort, id').all() as { id: number; slug: string; name: string; about: string; steps: string }[];
    // the fixed conveyors, and only the three latest goals of the headquarters
    const goals = all.filter((p) => p.slug.startsWith('goal-')).slice(-3);
    const rows = [...all.filter((p) => !p.slug.startsWith('goal-')), ...goals];
    return rows.map((p) => {
      const steps = JSON.parse(p.steps) as { agent: string; title: string }[];
      const run = this.db.prepare('SELECT id, status FROM agent_runs WHERE pipeline_id = ? ORDER BY id DESC LIMIT 1').get(p.id) as { id: number; status: string } | undefined;
      const tasks = run ? (this.db.prepare('SELECT id, stage, status FROM agent_tasks WHERE run_id = ?').all(run.id) as { id: number; stage: number; status: AgentTaskStatus }[]) : [];
      const names = new Map((this.db.prepare('SELECT slug, name FROM agents').all() as { slug: string; name: string }[]).map((a) => [a.slug, a.name]));
      return {
        slug: p.slug,
        name: p.name,
        about: p.about,
        runId: run?.id ?? null,
        runStatus: run?.status ?? null,
        stages: steps.map((st, i) => {
          const task = tasks.find((x) => x.stage === i);
          return { agent: st.agent, agentName: names.get(st.agent) ?? st.agent, title: st.title, taskId: task?.id ?? null, status: task?.status ?? 'pending' };
        }),
      };
    });
  }

  /**
   * The ledger of autonomous decisions (after StarNet's autonomy ledger): every time the office starts, skips or puts off
   * work on its own it leaves a line with the reason. The same decision repeated in a row is written once.
   */
  decide(source: 'routine' | 'autorun' | 'leash' | 'plan', kind: 'fire' | 'skip' | 'defer', agentId: number | null, taskId: number | null, reason: string): void {
    const last = this.db.prepare('SELECT source, kind, agent_id, reason FROM agent_decisions ORDER BY id DESC LIMIT 1').get() as { source: string; kind: string; agent_id: number | null; reason: string } | undefined;
    if (kind !== 'fire' && last && last.source === source && last.kind === kind && last.agent_id === agentId && last.reason === reason) return;
    this.db.prepare('INSERT INTO agent_decisions (at, source, kind, agent_id, task_id, reason) VALUES (?, ?, ?, ?, ?, ?)').run(nowIso(this.deps.clock), source, kind, agentId, taskId, reason.slice(0, 240));
    this.db.prepare('DELETE FROM agent_decisions WHERE id < (SELECT MAX(id) FROM agent_decisions) - 500').run();
  }

  decisions(limit = 40): AgentDecision[] {
    return (
      this.db
        .prepare('SELECT d.id, d.at, d.source, d.kind, d.task_id AS taskId, d.reason, a.name AS agent FROM agent_decisions d LEFT JOIN agents a ON a.id = d.agent_id ORDER BY d.id DESC LIMIT ?')
        .all(limit) as (Omit<AgentDecision, 'agent'> & { agent: string | null })[]
    ).map((r) => ({ ...r, agent: r.agent ?? '' })) as AgentDecision[];
  }

  /**
   * Scout (after StarNet's Scout): from what the person has already said, code (no model, no spend) stages ideas, each with its
   * reason. Two sources: work he marked «хорошо» (develop it further) and tasks that failed lately (try again). An idea is
   * proposed once; approving it queues the task, dismissing it denylists its fingerprint for good.
   */
  scout(): number {
    const norm = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const now = this.deps.clock.now().getTime();
    const since = (days: number): string => new Date(now - days * 86_400_000).toISOString();
    const open = new Set((this.db.prepare("SELECT title FROM agent_tasks WHERE status IN ('queued', 'running', 'waiting')").all() as { title: string }[]).map((r) => norm(r.title)));
    const stage = (agentId: number, title: string, brief: string, why: string): boolean => {
      const fp = `${agentId}:${norm(title)}`;
      if (open.has(norm(title))) return false;
      const done = this.db.prepare('INSERT OR IGNORE INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(fp, agentId, title.slice(0, 200), brief.slice(0, 2000), why.slice(0, 400), nowIso(this.deps.clock));
      return done.changes > 0;
    };
    // 19.11 (Lelouch): an unanswered idea stays on the Altar until he answers it; nothing expires on its own
    let made = 0;
    const liked = this.db
      .prepare("SELECT f.agent_id AS agentId, f.note, t.title FROM agent_feedback f JOIN agent_tasks t ON t.id = f.task_id WHERE f.verdict = 'good' AND f.created_at >= ? ORDER BY f.id DESC LIMIT 6")
      .all(since(30)) as { agentId: number; note: string; title: string }[];
    // A lesson on serial work («Учебные письма · тренировка 4», «Письма следующим лидам · сегодня 3») is already a rule and the
    // next batch comes anyway: «develop it» would only repeat the series. Only a one-off piece of work is offered further.
    const stem = (t: string): string => norm(t.replace(/\([^)]*\)/g, ' ').replace(/\d+|сегодня|догоняем день|тренировка/gi, ' '));
    const serial = (agentId: number, title: string): boolean =>
      (this.db.prepare('SELECT title FROM agent_tasks WHERE agent_id = ?').all(agentId) as { title: string }[]).filter((r) => stem(r.title) === stem(title)).length > 1;
    for (const l of liked) if (!/^\s*\[урок/i.test(l.note) && !serial(l.agentId, l.title) && stage(l.agentId, `Развить: ${l.title.replace(/^Развить: /, '')}`, `Ты отметил прошлый результат «${l.title}» как хороший: «${l.note}». Сделай следующий шаг в том же направлении, не повторяя сделанное.`, `ты отметил «${l.title}» как хорошее: «${l.note.slice(0, 120)}»`)) made += 1;
    // the system's own learning (scout, sieve, quests) comes back by itself: no «again» or «make it a routine» for it
    const failed = this.db
      .prepare(
        "SELECT agent_id AS agentId, title, brief, id FROM agent_tasks WHERE status = 'failed' AND updated_at >= ? AND origin NOT LIKE 'rhythm:%' AND agent_id NOT IN (SELECT id FROM agents WHERE slug IN ('sys-scout', 'sys-sieve', 'sys-reviewer')) AND title NOT LIKE 'Квесты саморазвития%' ORDER BY updated_at DESC LIMIT 6",
      )
      .all(since(3)) as { agentId: number; title: string; brief: string; id: number }[];
    for (const f of failed) {
      if (/^Ещё раз: /.test(f.title)) continue;
      if (stage(f.agentId, `Ещё раз: ${f.title}`, f.brief, `задача #${f.id} упала за последние три дня и не повторялась`)) made += 1;
    }
    // skill ladder (the video's «done by hand 3 times → automate»): the same job done again and again, no complaints, nothing outbound
    // — and not a job a schedule already runs (origin «rhythm:…», 11.12: four such ideas for the Pulse waited on the Altar)
    const repeated = this.db
      .prepare(
        `SELECT t.agent_id AS agentId, t.title, t.brief, COUNT(*) AS n FROM agent_tasks t JOIN agents a ON a.id = t.agent_id
         WHERE t.status = 'done' AND a.outbound = 0 AND t.run_id IS NULL AND t.updated_at >= ? AND t.title NOT LIKE '%(ежедневно)%' AND t.title NOT LIKE '%(еженедельно)%'
           AND t.title NOT LIKE 'Сделать рутиной:%' AND t.title NOT LIKE 'Ещё раз:%' AND t.title NOT LIKE 'Развить:%'
           AND a.slug NOT IN ('sys-scout', 'sys-sieve', 'sys-reviewer') AND t.title NOT LIKE 'Квесты саморазвития%'
           AND NOT EXISTS (SELECT 1 FROM agent_feedback f WHERE f.task_id = t.id AND f.verdict = 'bad')
           AND NOT EXISTS (SELECT 1 FROM agent_tasks r WHERE r.agent_id = t.agent_id AND lower(r.title) = lower(t.title) AND r.origin LIKE 'rhythm:%')
         GROUP BY t.agent_id, lower(t.title) HAVING COUNT(*) >= 3 ORDER BY n DESC LIMIT 4`,
      )
      .all(since(30)) as { agentId: number; title: string; brief: string; n: number }[];
    const already = new Set((this.db.prepare('SELECT agent_id AS a, title FROM agent_routines').all() as { a: number; title: string }[]).map((r) => `${r.a}:${norm(r.title)}`));
    for (const r of repeated) {
      if (already.has(`${r.agentId}:${norm(r.title)}`)) continue;
      if (stage(r.agentId, `Сделать рутиной: ${r.title}`, r.brief, `сделано ${r.n} раза за месяц без единой претензии — пора делать самой каждый день (отправки наружу это не касается)`)) made += 1;
    }
    if (made) this.decide('routine', 'fire', null, null, `разведка: ${made} новых предложений ждут твоего решения`);
    return made;
  }

  routines(): { id: number; agent: string; title: string }[] {
    return this.db.prepare('SELECT r.id, a.name AS agent, r.title FROM agent_routines r JOIN agents a ON a.id = r.agent_id WHERE r.on_ = 1 ORDER BY r.id').all() as { id: number; agent: string; title: string }[];
  }

  routineOff(id: number): void {
    this.db.prepare('UPDATE agent_routines SET on_ = 0 WHERE id = ?').run(id);
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
  }

  proposals(): AgentProposal[] {
    const rows = this.db
      .prepare(
        "SELECT p.id, p.title, p.why, p.brief, p.agent_id AS agentId, p.created_at AS at, a.name AS agent, a.slug, a.role, a.goal FROM agent_proposals p JOIN agents a ON a.id = p.agent_id WHERE p.status = 'proposed' AND p.kind = 'idea' ORDER BY p.id DESC LIMIT 30",
      )
      .all() as { id: number; title: string; why: string; brief: string; agentId: number; at: string; agent: string; slug: string; role: string; goal: string }[];
    return rows.map((r) => {
      const stock = ROSTER.find((x) => x.slug === r.slug);
      const me = stock?.plain ?? r.role;
      const isRoutine = r.title.startsWith('Сделать рутиной: ');
      const real = r.title.replace(/^(Сделать рутиной|Ещё раз|Развить): /, '');
      const last = this.db.prepare("SELECT result, updated_at FROM agent_tasks WHERE agent_id = ? AND status IN ('done', 'waiting') AND result <> '' AND (title = ? OR title LIKE ?) ORDER BY id DESC LIMIT 1").get(r.agentId, real, `${real}%`) as { result: string; updated_at: string } | undefined;
      const intent = isRoutine
        ? `Предлагаю делать «${real}» самостоятельно каждый день, без твоей команды. Причина: ${r.why}.`
        : r.title.startsWith('Ещё раз: ')
          ? `Предлагаю повторить «${real}»: ${r.why}.`
          : r.title.startsWith('Развить: ')
            ? `Предлагаю сделать следующий шаг после «${real}»: ${r.why}.`
            : `Предлагаю: ${r.title}. Причина: ${r.why}.`;
      const outcome = isRoutine
        ? 'Если «да»: задача будет ставиться сама каждый день (раз в сутки, пока включён автозапуск), её можно выключить крестиком в списке рутин. Если «нет»: предложение исчезнет и повторно не придёт.'
        : 'Если «да»: задача встанет в очередь и сделается. Если «нет»: больше не предложу.';
      const what = `Что я делаю: ${me}

${intent}

${outcome}`;
      const detail = [
        `Агент: ${r.agent}`,
        `Роль: ${r.role}`,
        `Цель: ${r.goal}`,
        `Что именно сделает (бриф): ${r.brief || '—'}`,
        last ? `Последний результат этого дела (${last.updated_at.slice(0, 10)}):\n${last.result.slice(0, 1200)}` : 'Раньше это дело ещё не давало результата.',
      ].join('\n\n');
      return { id: r.id, title: r.title, why: r.why, at: r.at, agent: r.agent, what, detail };
    });
  }

  /**
   * A lesson from a run that went wrong (22.11, StarNet failreview.js): a candidate only, it waits on the Altar; on «да» it
   * becomes a correction in the agent's brief («Ошибки, которые тебе уже указывали»). One per agent a day at most.
   */
  proposeLesson(agentId: number, taskId: number, lesson: string, why: string): boolean {
    return this.proposeLessonId(agentId, taskId, lesson, why) !== null;
  }

  /** The same as proposeLesson, with the proposal's id (the archive of S3X://SYSTEM links its cards to it). */
  proposeLessonId(agentId: number, taskId: number, lesson: string, why: string): number | null {
    const day = nowIso(this.deps.clock).slice(0, 10);
    const today = this.db.prepare("SELECT 1 FROM agent_proposals WHERE agent_id = ? AND kind = 'lesson' AND substr(created_at, 1, 10) = ?").get(agentId, day);
    if (today) return null;
    const text = lesson.replace(/\s+/g, ' ').trim().slice(0, 240);
    const fp = `lesson:${agentId}:${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`;
    const r = this.db
      .prepare("INSERT OR IGNORE INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at, kind, task_id) VALUES (?, ?, ?, ?, ?, ?, 'lesson', ?)")
      .run(fp, agentId, text, text, why.slice(0, 400), nowIso(this.deps.clock), taskId);
    if (!r.changes) return null;
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
    return Number(r.lastInsertRowid);
  }

  /**
   * The agent asks instead of guessing (22.11, StarNet Task Briefs): one question, 2–3 options, at most two questions per
   * task. The task waits; the owner's answer (on the Altar or the phone) goes into its conversation and it continues.
   */
  askOwner(agentId: number, taskId: number, question: string, options: string[], recommended: string): { id: number } {
    const asked = (this.db.prepare("SELECT COUNT(*) AS n FROM agent_proposals WHERE task_id = ? AND kind = 'question'").get(taskId) as { n: number }).n;
    if (asked >= 2) throw new DeskError('VALIDATION', 'two questions per task at most: decide by yourself and say why in the result');
    const opts = [...new Set(options.map((o) => o.replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 3);
    if (opts.length < 2) throw new DeskError('VALIDATION', 'give 2–3 different options');
    const rec = opts.find((o) => o.toLowerCase() === recommended.trim().toLowerCase()) ?? '';
    const r = this.db
      .prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at, kind, options, task_id) VALUES (?, ?, ?, '', ?, ?, 'question', ?, ?)")
      .run(`question:${taskId}:${asked + 1}`, agentId, question.replace(/\s+/g, ' ').trim().slice(0, 300), rec ? `советую: ${rec}` : '', nowIso(this.deps.clock), JSON.stringify(opts), taskId);
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
    return { id: Number(r.lastInsertRowid) };
  }

  /**
   * The task stops to wait for the owner's answer. Not setTaskState('waiting'): that one is for finished work, it clears the
   * saved conversation and moves the conveyor on, and here the conversation must go on from this very step.
   */
  waitForAnswer(taskId: number, text: string): void {
    this.db.prepare("UPDATE agent_tasks SET status = 'waiting', result = ?, updated_at = ? WHERE id = ?").run(text, nowIso(this.deps.clock), taskId);
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
  }

  /** The question this task waits on, if any. */
  openQuestion(taskId: number): string | null {
    return (this.db.prepare("SELECT title FROM agent_proposals WHERE task_id = ? AND kind = 'question' AND status = 'proposed' ORDER BY id DESC").get(taskId) as { title: string } | undefined)?.title ?? null;
  }

  /** The owner answered: the answer joins the task's conversation and the task is queued to go on from where it stopped. */
  answerQuestion(id: number, choice: string): void {
    const row = this.db.prepare("SELECT title, options, task_id AS taskId FROM agent_proposals WHERE id = ? AND kind = 'question' AND status = 'proposed'").get(id) as { title: string; options: string; taskId: number | null } | undefined;
    if (!row || row.taskId === null) throw new DeskError('NOT_FOUND', 'вопрос уже разобран');
    const answer = choice.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!answer) throw new DeskError('VALIDATION', 'пустой ответ');
    const say = `Ответ Lelouch на твой вопрос «${row.title}»: ${answer}. Продолжай задачу с этим.`;
    this.db.prepare("UPDATE agent_proposals SET status = 'approved', why = trim(why || ' · ответ: ' || ?) WHERE id = ?").run(answer, id);
    this.addToConversation(row.taskId, say);
    const task = this.task(row.taskId);
    if (task.status === 'waiting') this.setTaskState(row.taskId, 'queued', task.result);
    this.appendLog(row.taskId, `ответ Lelouch: ${answer}`, 'say');
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
  }

  /** A line for the task's conversation: into the saved checkpoint when there is one, into its brief otherwise. */
  private addToConversation(taskId: number, text: string): void {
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
   * A word to a task while it runs (22.11, StarNet steer-buffer): a running task takes it at its next step; a task that has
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

  /**
   * The habitat's two review keys decided a lesson by themselves (habitat module, 11.12): no correction is written into
   * agent_feedback here — the habitat keeps the rule on trial in its own table and the brief reads it from there, so
   * the owner can take it back out. False when the lesson was decided already (the owner was quicker on the Altar).
   */
  decideByKeys(id: number, approve: boolean): boolean {
    const r = this.db.prepare("UPDATE agent_proposals SET status = ? WHERE id = ? AND kind = 'lesson' AND status = 'proposed'").run(approve ? 'approved' : 'dismissed', id);
    if (!r.changes) return false;
    new Archive(this.db, () => this.deps.clock.now()).decided(id, approve);
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
    return true;
  }

  proposalAct(id: number, approve: boolean): AgentTask | null {
    const task = this.actOnProposal(id, approve);
    // the archive of S3X://SYSTEM: the cards a quest or lesson stood on become rules on «да», checked facts on «нет»
    new Archive(this.db, () => this.deps.clock.now()).decided(id, approve);
    if (task) this.db.prepare('UPDATE archive_quests SET task_id = ? WHERE proposal_id = ?').run(task.id, id);
    return task;
  }

  private actOnProposal(id: number, approve: boolean): AgentTask | null {
    const kind = (this.db.prepare("SELECT kind FROM agent_proposals WHERE id = ? AND status = 'proposed'").get(id) as { kind: string } | undefined)?.kind;
    if (kind === 'lesson') {
      const l = this.db.prepare('SELECT agent_id AS agentId, task_id AS taskId, brief FROM agent_proposals WHERE id = ?').get(id) as { agentId: number; taskId: number | null; brief: string };
      this.db.prepare('UPDATE agent_proposals SET status = ? WHERE id = ?').run(approve ? 'approved' : 'dismissed', id);
      // the owner's yes makes the lesson one of the corrections every run of this agent carries
      if (approve) this.db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, ?, 'bad', ?, ?)").run(l.agentId, l.taskId, l.brief, nowIso(this.deps.clock));
      this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
      return null;
    }
    if (kind === 'question') {
      const q = this.db.prepare('SELECT options, why FROM agent_proposals WHERE id = ?').get(id) as { options: string; why: string };
      // «да» = the agent's own recommendation (or its first option); «нет» = «decide by yourself»
      const opts = JSON.parse(q.options || '[]') as string[];
      const rec = /советую: (.+)/.exec(q.why)?.[1]?.trim();
      this.answerQuestion(id, approve ? (rec ?? opts[0] ?? 'как советуешь') : 'реши сама, как считаешь лучше, и в итоге коротко объясни почему');
      return null;
    }
    const row = this.db.prepare("SELECT agent_id AS agentId, title, brief FROM agent_proposals WHERE id = ? AND status = 'proposed'").get(id) as { agentId: number; title: string; brief: string } | undefined;
    if (!row) throw new DeskError('NOT_FOUND', 'предложение уже разобрано');
    this.db.prepare('UPDATE agent_proposals SET status = ? WHERE id = ?').run(approve ? 'approved' : 'dismissed', id);
    if (approve && row.title.startsWith('Сделать рутиной: ')) {
      const real = row.title.slice('Сделать рутиной: '.length);
      this.db.prepare('INSERT OR IGNORE INTO agent_routines (agent_id, title, brief, every, created_at) VALUES (?, ?, ?, ?, ?)').run(row.agentId, real, row.brief, 'daily', nowIso(this.deps.clock));
      this.decide('routine', 'fire', row.agentId, null, `«${real}» теперь ежедневная рутина`);
      this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
      return null;
    }
    // a quest for the terminal (S3X://SYSTEM): code of REVERSE, done by Llivel or the Eye; the office has nothing to run
    if (approve && row.title.startsWith(TERMINAL_QUEST)) {
      this.decide('routine', 'fire', row.agentId, null, `квест ждёт Лливель или Глаза в терминале: ${row.title.slice(TERMINAL_QUEST.length)}`);
      this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
      return null;
    }
    return approve ? this.createTask(row.agentId, row.title, row.brief) : null;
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

  /** The day's leash: how many tasks the office may start by itself in a local day (a restart does not reset it). */
  leash(): { used: number; cap: number } {
    const day = toDayKey(this.deps.clock.now());
    const used = this.meta('beats_day') === day ? Number(this.meta('beats_used') ?? '0') || 0 : 0;
    const cap = Math.max(0, Number(this.meta('beats_cap') ?? '') || 60);
    return { used, cap };
  }

  /** Spends one start from the leash; false when the day's allowance is gone. */
  takeBeat(): boolean {
    const { used, cap } = this.leash();
    if (used >= cap) return false;
    this.setMeta('beats_day', toDayKey(this.deps.clock.now()));
    this.setMeta('beats_used', String(used + 1));
    return true;
  }

  /** How many different agents may work at the same moment. */
  parallel(): number {
    return Math.min(8, Math.max(1, Number(this.meta('parallel') ?? '') || 4));
  }

  meta(key: string): string | null {
    return (this.db.prepare('SELECT value FROM agent_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO agent_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  engineRows(): EngineRow[] {
    return this.db.prepare('SELECT * FROM agent_engines ORDER BY priority, slot').all() as EngineRow[];
  }

  engines(hasKey: (slot: number) => boolean): AgentEngine[] {
    return this.engineRows().map((r) => ({
      slot: r.slot,
      name: r.name,
      baseUrl: r.base_url,
      model: r.model,
      priority: r.priority,
      enabled: r.enabled === 1,
      hasKey: hasKey(r.slot),
      cooldownUntil: r.cooldown_until,
      lastError: r.last_error,
      ok: r.ok_count,
      fail: r.fail_count,
      reqCap: r.req_cap,
      tokenCap: r.token_cap,
      dayReq: r.day_key === this.dayKey() ? r.day_req : 0,
      dayTokens: r.day_key === this.dayKey() ? r.day_tokens : 0,
    }));
  }

  dayKey(): string {
    return this.deps.clock.now().toISOString().slice(0, 10);
  }

  /** True while the engine still has room in today's budget. */
  withinBudget(e: { req_cap: number; token_cap: number; day_key: string; day_req: number; day_tokens: number }): boolean {
    if (e.day_key !== this.dayKey()) return true;
    if (e.req_cap > 0 && e.day_req >= e.req_cap) return false;
    if (e.token_cap > 0 && e.day_tokens >= e.token_cap) return false;
    return true;
  }

  /** Counts one request (and its tokens) against today's budget. */
  spend(slot: number, tokens: number): void {
    const day = this.dayKey();
    this.db
      .prepare(
        'UPDATE agent_engines SET day_req = CASE WHEN day_key = ? THEN day_req + 1 ELSE 1 END, day_tokens = CASE WHEN day_key = ? THEN day_tokens + ? ELSE ? END, day_key = ? WHERE slot = ?',
      )
      .run(day, day, tokens, tokens, day, slot);
    this.db
      .prepare('INSERT INTO agent_engine_days (day, slot, req, tokens) VALUES (?, ?, 1, ?) ON CONFLICT (day, slot) DO UPDATE SET req = req + 1, tokens = tokens + excluded.tokens')
      .run(day, slot, tokens);
  }

  /** First start: Gemini and Groq are waiting for their keys, with budgets that keep both inside the free tier. */
  seedEngines(): void {
    if (this.meta('engines_seeded') === '1') return;
    if (this.engineRows().length === 0) {
      this.saveEngine({ slot: 1, name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.8-flash', priority: 10, enabled: true, reqCap: 150, tokenCap: 0 });
      this.saveEngine({ slot: 2, name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', priority: 20, enabled: true, reqCap: 300, tokenCap: 150000 });
    }
    this.setMeta('engines_seeded', '1');
  }

  saveEngine(e: { slot: number; name: string; baseUrl: string; model: string; priority: number; enabled: boolean; reqCap: number; tokenCap: number }): void {
    this.db
      .prepare(
        `INSERT INTO agent_engines (slot, name, base_url, model, priority, enabled, req_cap, token_cap) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slot) DO UPDATE SET name = excluded.name, base_url = excluded.base_url, model = excluded.model, priority = excluded.priority, enabled = excluded.enabled, req_cap = excluded.req_cap, token_cap = excluded.token_cap, cooldown_until = NULL`,
      )
      .run(e.slot, e.name, e.baseUrl, e.model, e.priority, e.enabled ? 1 : 0, e.reqCap, e.tokenCap);
  }

  removeEngine(slot: number): void {
    this.db.prepare('DELETE FROM agent_engines WHERE slot = ?').run(slot);
  }

  /** Switched off until the owner turns it back on (an engine that wants payment or a new key, 11.12). */
  switchOffEngine(slot: number, why: string): void {
    this.db.prepare('UPDATE agent_engines SET enabled = 0, last_error = ? WHERE slot = ?').run(why.slice(0, 300), slot);
  }

  engineResult(slot: number, ok: boolean, error: string, cooldownUntil: string | null): void {
    if (ok) this.db.prepare("UPDATE agent_engines SET ok_count = ok_count + 1, last_error = '', cooldown_until = NULL WHERE slot = ?").run(slot);
    else this.db.prepare('UPDATE agent_engines SET fail_count = fail_count + 1, last_error = ?, cooldown_until = ? WHERE slot = ?').run(error.slice(0, 300), cooldownUntil, slot);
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
        waitingYes: count("SELECT COUNT(*) AS n FROM agent_tasks WHERE status = 'waiting'") + (has('altar_items') ? count("SELECT COUNT(*) AS n FROM altar_items WHERE status = 'waiting'") : 0),
        sent: has('outreach_log') ? count('SELECT COUNT(*) AS n FROM outreach_log WHERE sent_at >= ?', since) : 0,
        companies: has('fo_prospects') ? count('SELECT COUNT(*) AS n FROM fo_prospects WHERE created_at >= ?', since) : 0,
        offers: has('bids') ? count('SELECT COUNT(*) AS n FROM bids WHERE sent_on >= ?', sinceDay) : 0,
      },
    };
  }

  overview(): AgentInfo[] {
    return (this.db.prepare(`${AGENT_SQL} ORDER BY a.sort, a.id`).all() as AgentRow[]).map(toAgent);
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

  createTask(agentId: number, title: string, brief: string, opts: { kind?: string; origin?: string } = {}): AgentTask {
    const agent = this.agent(agentId);
    // «dismiss denylists the fingerprint» (StarNet scout): an idea you rejected within two weeks is not made again
    const again = this.rejectedTwin(agentId, title);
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
   * The agent's system card. `bare` (13.12, the habitat's agent exam) leaves out everything the agent LEARNED — the
   * owner's corrections and praise, the habitat's rules, its «сейчас», the approved samples and its recent work — and
   * keeps what it was GIVEN: role, goal, rules, tools, playbooks and materials. The exam compares the two.
   */
  brief(agentId: number, taskId?: number, readFile?: (rel: string) => string | null, opts: { bare?: boolean; omit?: string[] } = {}): string {
    const agent = this.agent(agentId);
    const bare = opts.bare === true;
    const bad = bare ? [] : (this.db.prepare("SELECT * FROM agent_feedback WHERE agent_id = ? AND verdict = 'bad' ORDER BY id DESC LIMIT 12").all(agentId) as FeedbackRow[]);
    const good = bare ? [] : (this.db.prepare("SELECT * FROM agent_feedback WHERE agent_id = ? AND verdict = 'good' ORDER BY id DESC LIMIT 4").all(agentId) as FeedbackRow[]);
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
    if (bad.length) parts.push(`Ошибки, которые тебе уже указывали (не повторять):\n${bad.map((f) => `- ${lesson(f.note)}`).join('\n')}`);
    if (good.length) parts.push(`Что получилось хорошо (держать планку):\n${good.map((f) => `- ${lesson(f.note)}`).join('\n')}`);
    // the rules the system learned by itself (habitat): proven ones, and the ones on trial that the guard is watching
    if (!bare && hasTable(this.db, 'habitat_rules')) {
      const learned = this.db
        // the owner's approved lesson is already among the corrections above (agent_feedback): not told twice (13.12)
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
    // the agent's «сейчас» from the records (13.12, agent-now.ts): its numbers, what was caught, its rules and open questions
    const nowCard = bare ? '' : agentNow(this.db, agentId, this.deps.clock.now());
    if (nowCard) parts.push(nowCard);
    // the work itself the owner rated good (22.11): the level, the tone and the length to keep; its facts belong to its own task
    const samples = good
      .filter((f) => f.task_id !== null)
      .slice(0, 2)
      .map((f) => this.db.prepare("SELECT title, result FROM agent_tasks WHERE id = ? AND result <> ''").get(f.task_id) as { title: string; result: string } | undefined)
      .filter((t): t is { title: string; result: string } => !!t);
    if (samples.length)
      parts.push(
        `Образцы работы, которую Lelouch одобрил (держи тот же уровень, тон и длину; факты из них не переносить):\n${samples.map((t) => `«${t.title}»:\n${t.result.slice(0, 600)}${t.result.length > 600 ? '…' : ''}`).join('\n\n')}`,
      );
    const stock = ROSTER.find((r) => r.slug === agent.slug);
    const taskText = taskId !== undefined ? (() => { const t = this.task(taskId); return `${t.title} ${t.brief}`; })() : '';
    for (const p of pickPlaybooks(stock?.playbooks ?? [], taskText)) parts.push(`Плейбук «${p.name}» (рабочий метод):\n${p.text}`);
    const recent = bare ? [] : this.recent(agentId);
    if (recent.length) parts.push('Недавно сделано (продолжай с того же места, не повторяй):\n' + recent.map((r) => `- ${r.title}: ${r.result.slice(0, 250)}`).join('\n'));
    if (readFile) {
      for (const rel of agent.files) {
        const text = readFile(rel);
        if (text) parts.push(`Материал «${rel}»:\n${text.slice(0, 2500)}`);
      }
    }
    if (taskId !== undefined) {
      const task = this.task(taskId);
      parts.push(`Задача: ${task.title}`);
      if (task.brief) parts.push(`Подробности: ${task.brief}`);
    }
    parts.push('В конце: что сделано, что осталось, что ждёт решения человека.');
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
