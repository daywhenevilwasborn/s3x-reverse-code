import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { actionsContract } from '@shared/contracts/core';
import { agentsService } from '../services';
import { OutboxService } from '../mail/outbox';
import { goalRunsPass } from './goal-runs';

let app: TestApp;
afterEach(() => app?.close());

const NOW = '2026-12-24T10:00:00.000Z';
const at = (h: number) => new Date(Date.parse(NOW) + h * 3_600_000);

/** A goal of two stages (and the summary every plan gets), its first stage in the queue. */
function goal() {
  app = createTestApp({ now: NOW, modules: ['agents', 'leads', 'templates'] });
  const svc = agentsService(app.ctx);
  const hq = svc.bySlug('llivel')!;
  const id = svc.createTask(hq.id, 'Цель: понять причину задержки', '');
  const goalId = typeof id === 'number' ? id : (id as { id: number }).id;
  const run = svc.startPlan(goalId, 'понять причину задержки', [
    { agent: 'hunter', title: 'Собрать', brief: '' },
    { agent: 'letters', title: 'Черновик', brief: '' },
  ]);
  const tasks = () => app.ctx.db.prepare('SELECT id, stage, status FROM agent_tasks WHERE run_id = ? ORDER BY stage').all(run) as { id: number; stage: number; status: string }[];
  const state = () => (app.ctx.db.prepare('SELECT status FROM agent_runs WHERE id = ?').get(run) as { status: string }).status;
  return { svc, run, goalId, tasks, state };
}

describe('a goal does not die of one bad stage (24.12)', () => {
  it('the broken stage goes back to the queue once; the second failure stands', () => {
    const { svc, run, tasks, state } = goal();
    svc.setTaskState(tasks()[0]!.id, 'failed', '');
    expect(state()).toBe('failed');
    expect(goalRunsPass(app.ctx, svc, at(1)).retried).toEqual([run]);
    expect([state(), tasks()[0]!.status]).toEqual(['running', 'queued']);
    svc.setTaskState(tasks()[0]!.id, 'failed', '');
    expect(goalRunsPass(app.ctx, svc, at(2)).retried).toEqual([]);
    expect(state()).toBe('failed');
  });

  it('leaves alone an old failure and a goal whose quest is closed', () => {
    const { svc, goalId, tasks } = goal();
    svc.setTaskState(tasks()[0]!.id, 'failed', '');
    expect(goalRunsPass(app.ctx, svc, at(24 * 4)).retried).toEqual([]);
    app.ctx.db.prepare("INSERT INTO archive_quests (proposal_id, who, task_id, created_at, done_at) VALUES (1, 'office', ?, ?, ?)").run(goalId, NOW, NOW);
    expect(goalRunsPass(app.ctx, svc, at(1)).retried).toEqual([]);
  });

  it('a stage closed from outside does not hang the goal: the next one is made, once', () => {
    const { svc, run, tasks } = goal();
    svc.setTask(tasks()[0]!.id, 'done', 'собрано');
    expect(tasks()).toHaveLength(1);
    expect(goalRunsPass(app.ctx, svc, at(1)).moved).toEqual([]); // not quiet for long enough yet
    expect(goalRunsPass(app.ctx, svc, at(3)).moved).toEqual([run]);
    expect(tasks().map((t) => t.status)).toEqual(['done', 'queued']);
    expect(goalRunsPass(app.ctx, svc, at(9)).moved).toEqual([]);
  });

  const summary = (first: string) => {
    const g = goal();
    for (const i of [0, 1]) g.svc.setTaskState(g.tasks()[i]!.id, 'done', 'собрано 12 писем');
    g.svc.setTaskState(g.tasks()[2]!.id, 'done', `${first}\n\nОтвет на цель.`);
    app.ctx.db.prepare("INSERT INTO agent_proposals (id, fingerprint, agent_id, title, brief, why, status, created_at) VALUES (7, 'q7', 1, 'Цель: понять', '', '', 'approved', ?)").run(NOW);
    app.ctx.db.prepare("INSERT INTO archive_quests (proposal_id, who, task_id, created_at, goal) VALUES (7, 'office', ?, ?, 'none')").run(g.goalId, NOW);
    const quest = () => app.ctx.db.prepare('SELECT done_at AS done, closed_by AS by, note FROM archive_quests WHERE proposal_id = 7').get() as { done: string | null; by: string; note: string };
    const verdict = () => g.svc.pipelines().find((p) => p.runId === g.run)!.verdict;
    return { ...g, quest, verdict };
  };

  it('a goal its summary calls missed is not a goal reached: the run ends, the quest stays open (27.12)', () => {
    const { svc, state, quest, verdict } = summary('ЦЕЛЬ: не достигнута — аналитик ничего не посчитал');
    expect([state(), verdict()]).toEqual(['done', 'missed']);
    expect(goalRunsPass(app.ctx, svc, at(1)).closed).toEqual([]);
    expect(quest().done).toBeNull();
  });

  it('a goal reached closes its quest, once, and the closing can be undone', async () => {
    const { svc, quest, verdict } = summary('**ЦЕЛЬ: достигнута** — причина названа, 177 писем разобраны');
    expect(verdict()).toBe('reached');
    expect(goalRunsPass(app.ctx, svc, at(1)).closed).toEqual([7]);
    expect(quest()).toMatchObject({ by: 'goal', note: expect.stringContaining('177 писем') });
    expect(goalRunsPass(app.ctx, svc, at(1)).closed).toEqual([]);
    await app.client(actionsContract).undoMechanic({ id: 'questGoals' });
    expect(quest().done).toBeNull();
    expect(goalRunsPass(app.ctx, svc, at(1)).closed).toEqual([]);
  });

  it('a letters task that asked the owner is not closed under his answer', () => {
    const { svc, tasks } = goal();
    svc.setTaskState(tasks()[0]!.id, 'done', 'собрано');
    const writer = svc.bySlug('letters')!;
    const task = tasks()[1]!.id;
    const q = svc.ownerDesk.askOwner(writer.id, task, 'Собирать черновик сейчас?', ['Да', 'Нет'], 'Нет');
    svc.ownerDesk.waitForAnswer(task, 'Вопрос к Lelouch');
    const outbox = new OutboxService(app.ctx, svc);
    expect(outbox.closeSettled(at(5))).toBe(0);
    svc.ownerDesk.answerQuestion(q.id, 'Нет');
    expect(tasks()[1]!.status).toBe('queued');
  });
});
