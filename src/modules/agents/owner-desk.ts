import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AgentDecision, AgentProposal, AgentTask } from './contract';
import { ROSTER } from './run/roster';
import { Archive } from './cardinal/archive';
import { TERMINAL_QUEST } from './cardinal/system-learning';
import type { AgentsService, AgentsServiceDeps } from './service';

/**
 * Everything that waits on the owner, part of the agents service: decisions taken and their log, proposals and lessons
 * offered for a «yes», questions an agent asked in the middle of a task, and the routines the owner switched off.
 */
export class OwnerDesk {
  constructor(
    private readonly svc: AgentsService,
    private readonly deps: AgentsServiceDeps,
  ) {}

  /**
   * The ledger of autonomous decisions (after StarNet's autonomy ledger): every time the office starts, skips or puts off
   * work on its own it leaves a line with the reason. The same decision repeated in a row is written once.
   */
  decide(source: 'routine' | 'autorun' | 'leash' | 'plan', kind: 'fire' | 'skip' | 'defer', agentId: number | null, taskId: number | null, reason: string): void {
    const last = this.deps.db.prepare('SELECT source, kind, agent_id, reason FROM agent_decisions ORDER BY id DESC LIMIT 1').get() as { source: string; kind: string; agent_id: number | null; reason: string } | undefined;
    if (kind !== 'fire' && last && last.source === source && last.kind === kind && last.agent_id === agentId && last.reason === reason) return;
    this.deps.db.prepare('INSERT INTO agent_decisions (at, source, kind, agent_id, task_id, reason) VALUES (?, ?, ?, ?, ?, ?)').run(nowIso(this.deps.clock), source, kind, agentId, taskId, reason.slice(0, 240));
    this.deps.db.prepare('DELETE FROM agent_decisions WHERE id < (SELECT MAX(id) FROM agent_decisions) - 500').run();
  }

  decisions(limit = 40): AgentDecision[] {
    return (
      this.deps.db
        .prepare('SELECT d.id, d.at, d.source, d.kind, d.task_id AS taskId, d.reason, a.name AS agent FROM agent_decisions d LEFT JOIN agents a ON a.id = d.agent_id ORDER BY d.id DESC LIMIT ?')
        .all(limit) as (Omit<AgentDecision, 'agent'> & { agent: string | null })[]
    ).map((r) => ({ ...r, agent: r.agent ?? '' })) as AgentDecision[];
  }

  routines(): { id: number; agent: string; title: string }[] {
    return this.deps.db.prepare('SELECT r.id, a.name AS agent, r.title FROM agent_routines r JOIN agents a ON a.id = r.agent_id WHERE r.on_ = 1 ORDER BY r.id').all() as { id: number; agent: string; title: string }[];
  }

  routineOff(id: number): void {
    this.deps.db.prepare('UPDATE agent_routines SET on_ = 0 WHERE id = ?').run(id);
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
  }

  proposals(): AgentProposal[] {
    const rows = this.deps.db
      .prepare(
        "SELECT p.id, p.title, p.why, p.brief, p.agent_id AS agentId, p.created_at AS at, a.name AS agent, a.slug, a.role, a.goal FROM agent_proposals p JOIN agents a ON a.id = p.agent_id WHERE p.status = 'proposed' AND p.kind = 'idea' ORDER BY p.id DESC LIMIT 30",
      )
      .all() as { id: number; title: string; why: string; brief: string; agentId: number; at: string; agent: string; slug: string; role: string; goal: string }[];
    return rows.map((r) => {
      const stock = ROSTER.find((x) => x.slug === r.slug);
      const me = stock?.plain ?? r.role;
      const isRoutine = r.title.startsWith('Сделать рутиной: ');
      const real = r.title.replace(/^(Сделать рутиной|Ещё раз|Развить): /, '');
      const last = this.deps.db.prepare("SELECT result, updated_at FROM agent_tasks WHERE agent_id = ? AND status IN ('done', 'waiting') AND result <> '' AND (title = ? OR title LIKE ?) ORDER BY id DESC LIMIT 1").get(r.agentId, real, `${real}%`) as { result: string; updated_at: string } | undefined;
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
   * A lesson from a run that went wrong (StarNet failreview.js): a candidate only, it waits on the Altar; on «да» it
   * becomes a correction in the agent's brief («Ошибки, которые тебе уже указывали»). One per agent a day at most.
   */
  proposeLesson(agentId: number, taskId: number, lesson: string, why: string): boolean {
    return this.proposeLessonId(agentId, taskId, lesson, why) !== null;
  }

  /** The same as proposeLesson, with the proposal's id (the archive of S3X://SYSTEM links its cards to it). */
  proposeLessonId(agentId: number, taskId: number, lesson: string, why: string): number | null {
    const day = nowIso(this.deps.clock).slice(0, 10);
    const today = this.deps.db.prepare("SELECT 1 FROM agent_proposals WHERE agent_id = ? AND kind = 'lesson' AND substr(created_at, 1, 10) = ?").get(agentId, day);
    if (today) return null;
    const text = lesson.replace(/\s+/g, ' ').trim().slice(0, 240);
    const fp = `lesson:${agentId}:${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`;
    const r = this.deps.db
      .prepare("INSERT OR IGNORE INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at, kind, task_id) VALUES (?, ?, ?, ?, ?, ?, 'lesson', ?)")
      .run(fp, agentId, text, text, why.slice(0, 400), nowIso(this.deps.clock), taskId);
    if (!r.changes) return null;
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
    return Number(r.lastInsertRowid);
  }

  /**
   * The agent asks instead of guessing (StarNet Task Briefs): one question, 2–3 options, at most two questions per
   * task. The task waits; the owner's answer (on the Altar or the phone) goes into its conversation and it continues.
   */
  askOwner(agentId: number, taskId: number, question: string, options: string[], recommended: string): { id: number } {
    const asked = (this.deps.db.prepare("SELECT COUNT(*) AS n FROM agent_proposals WHERE task_id = ? AND kind = 'question'").get(taskId) as { n: number }).n;
    if (asked >= 2) throw new DeskError('VALIDATION', 'two questions per task at most: decide by yourself and say why in the result');
    const opts = [...new Set(options.map((o) => o.replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 3);
    if (opts.length < 2) throw new DeskError('VALIDATION', 'give 2–3 different options');
    const rec = opts.find((o) => o.toLowerCase() === recommended.trim().toLowerCase()) ?? '';
    const r = this.deps.db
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
    this.deps.db.prepare("UPDATE agent_tasks SET status = 'waiting', result = ?, updated_at = ? WHERE id = ?").run(text, nowIso(this.deps.clock), taskId);
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
  }

  /** The question this task waits on, if any. */
  openQuestion(taskId: number): string | null {
    return (this.deps.db.prepare("SELECT title FROM agent_proposals WHERE task_id = ? AND kind = 'question' AND status = 'proposed' ORDER BY id DESC").get(taskId) as { title: string } | undefined)?.title ?? null;
  }

  /** The owner answered: the answer joins the task's conversation and the task is queued to go on from where it stopped. */
  answerQuestion(id: number, choice: string): void {
    const row = this.deps.db.prepare("SELECT title, options, task_id AS taskId FROM agent_proposals WHERE id = ? AND kind = 'question' AND status = 'proposed'").get(id) as { title: string; options: string; taskId: number | null } | undefined;
    if (!row || row.taskId === null) throw new DeskError('NOT_FOUND', 'вопрос уже разобран');
    const answer = choice.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!answer) throw new DeskError('VALIDATION', 'пустой ответ');
    const say = `Ответ Lelouch на твой вопрос «${row.title}»: ${answer}. Продолжай задачу с этим.`;
    this.deps.db.prepare("UPDATE agent_proposals SET status = 'approved', why = trim(why || ' · ответ: ' || ?) WHERE id = ?").run(answer, id);
    this.svc.addToConversation(row.taskId, say);
    const task = this.svc.task(row.taskId);
    if (task.status === 'waiting') this.svc.setTaskState(row.taskId, 'queued', task.result);
    this.svc.appendLog(row.taskId, `ответ Lelouch: ${answer}`, 'say');
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
  }

  /**
   * The habitat's two review keys decided a lesson by themselves (habitat module): no correction is written into
   * agent_feedback here — the habitat keeps the rule on trial in its own table and the brief reads it from there, so
   * the owner can take it back out. False when the lesson was decided already (the owner was quicker on the Altar).
   */
  decideByKeys(id: number, approve: boolean): boolean {
    const r = this.deps.db.prepare("UPDATE agent_proposals SET status = ? WHERE id = ? AND kind = 'lesson' AND status = 'proposed'").run(approve ? 'approved' : 'dismissed', id);
    if (!r.changes) return false;
    new Archive(this.deps.db, () => this.deps.clock.now()).decided(id, approve);
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
    return true;
  }

  proposalAct(id: number, approve: boolean): AgentTask | null {
    const task = this.actOnProposal(id, approve);
    // the archive of S3X://SYSTEM: the cards a quest or lesson stood on become rules on «да», checked facts on «нет»
    new Archive(this.deps.db, () => this.deps.clock.now()).decided(id, approve);
    if (task) this.deps.db.prepare('UPDATE archive_quests SET task_id = ? WHERE proposal_id = ?').run(task.id, id);
    return task;
  }

  private actOnProposal(id: number, approve: boolean): AgentTask | null {
    const kind = (this.deps.db.prepare("SELECT kind FROM agent_proposals WHERE id = ? AND status = 'proposed'").get(id) as { kind: string } | undefined)?.kind;
    if (kind === 'lesson') {
      const l = this.deps.db.prepare('SELECT agent_id AS agentId, task_id AS taskId, brief FROM agent_proposals WHERE id = ?').get(id) as { agentId: number; taskId: number | null; brief: string };
      this.deps.db.prepare('UPDATE agent_proposals SET status = ? WHERE id = ?').run(approve ? 'approved' : 'dismissed', id);
      // the owner's yes makes the lesson one of the corrections every run of this agent carries
      if (approve) this.deps.db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, ?, 'bad', ?, ?)").run(l.agentId, l.taskId, l.brief, nowIso(this.deps.clock));
      this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
      return null;
    }
    if (kind === 'question') {
      const q = this.deps.db.prepare('SELECT options, why FROM agent_proposals WHERE id = ?').get(id) as { options: string; why: string };
      // «да» = the agent's own recommendation (or its first option); «нет» = «decide by yourself»
      const opts = JSON.parse(q.options || '[]') as string[];
      const rec = /советую: (.+)/.exec(q.why)?.[1]?.trim();
      this.answerQuestion(id, approve ? (rec ?? opts[0] ?? 'как советуешь') : 'реши сама, как считаешь лучше, и в итоге коротко объясни почему');
      return null;
    }
    const row = this.deps.db.prepare("SELECT agent_id AS agentId, title, brief FROM agent_proposals WHERE id = ? AND status = 'proposed'").get(id) as { agentId: number; title: string; brief: string } | undefined;
    if (!row) throw new DeskError('NOT_FOUND', 'предложение уже разобрано');
    this.deps.db.prepare('UPDATE agent_proposals SET status = ? WHERE id = ?').run(approve ? 'approved' : 'dismissed', id);
    if (approve && row.title.startsWith('Сделать рутиной: ')) {
      const real = row.title.slice('Сделать рутиной: '.length);
      this.deps.db.prepare('INSERT OR IGNORE INTO agent_routines (agent_id, title, brief, every, created_at) VALUES (?, ?, ?, ?, ?)').run(row.agentId, real, row.brief, 'daily', nowIso(this.deps.clock));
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
    return approve ? this.svc.createTask(row.agentId, row.title, row.brief, { duty: true }) : null;
  }
}
