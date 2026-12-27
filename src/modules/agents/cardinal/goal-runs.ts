import type { AppContext } from '@main/core/context';
import { truncate } from '@shared/text';
import { goalVerdict } from '../run/goal-verdict';
import type { AgentsService } from '../service';

/**
 * A goal of the headquarters does not die of one bad stage (24.12). A quest was approved, its first stage
 * met a free engine that kept silent, the conveyor was marked failed after 35 seconds, and the quest stood «approved»
 * for good with nobody working on it. A second goal hung as «running»: its last stage was closed from outside, so the
 * next one was never made. Every 15 minutes, with the stall guard:
 * - a failed goal gets its broken stage back in the queue once (its stages only read and draft; what leaves the building
 *   waits for the owner as always);
 * - a goal whose stage is finished and whose next one was never made goes on.
 * A goal whose quest is already closed is left alone.
 *
 * And a goal that is reached closes its quest (27.12): the summary says so by the goal's own sign of done. Only a quest
 * without a goal the code can read (`job:`, `drive:`) — those are closed by the job or the deficit itself, never by words.
 */
export const GOAL_RUNS = { retryWithinDays: 3, hungAfterHours: 2 } as const;

const RETRIED = (run: number): string => `goal.retry.${run}`;

interface GoalRun {
  id: number;
  status: string;
  updatedAt: string;
  steps: string;
  goal: number;
}

export function goalRunsPass(ctx: AppContext, svc: AgentsService, now: Date): { retried: number[]; moved: number[]; closed: number[] } {
  const since = new Date(now.getTime() - GOAL_RUNS.retryWithinDays * 86_400_000).toISOString();
  const runs = ctx.db
    .prepare(
      `SELECT r.id, r.status, r.updated_at AS updatedAt, p.steps, CAST(substr(p.slug, 6) AS INTEGER) AS goal
         FROM agent_runs r JOIN agent_pipelines p ON p.id = r.pipeline_id
        WHERE p.slug LIKE 'goal-%' AND r.status IN ('failed', 'running') AND r.updated_at >= ?
          AND NOT EXISTS (SELECT 1 FROM archive_quests q WHERE q.task_id = CAST(substr(p.slug, 6) AS INTEGER) AND q.done_at IS NOT NULL)`,
    )
    .all(since) as GoalRun[];
  const out = { retried: [] as number[], moved: [] as number[], closed: [] as number[] };
  for (const r of runs) {
    const last = ctx.db.prepare('SELECT id, stage, status, result, updated_at AS updatedAt FROM agent_tasks WHERE run_id = ? ORDER BY stage DESC, id DESC LIMIT 1').get(r.id) as
      | { id: number; stage: number; status: string; result: string; updatedAt: string }
      | undefined;
    if (!last) continue;
    if (r.status === 'failed') {
      if (last.status !== 'failed' || ctx.state.get(RETRIED(r.id))) continue;
      ctx.state.set(RETRIED(r.id), now.toISOString());
      ctx.db.prepare("UPDATE agent_runs SET status = 'running', updated_at = ? WHERE id = ?").run(now.toISOString(), r.id);
      svc.appendLog(last.id, 'цепочка цели оборвалась на этом шаге: вторая попытка', 'wait');
      svc.setTaskState(last.id, 'queued', last.result);
      out.retried.push(r.id);
      continue;
    }
    const quiet = now.getTime() - Date.parse(last.updatedAt) >= GOAL_RUNS.hungAfterHours * 3_600_000;
    if (last.status !== 'done' || !quiet) continue;
    svc.appendLog(last.id, 'шаг закончен, а следующий не был создан: веду цель дальше', 'wait');
    svc.advancePipeline(last.id);
    out.moved.push(r.id);
  }
  if (!ctx.settings.get().reverse.mechanics.questGoals) return out;
  const reached = ctx.db
    .prepare(
      `SELECT q.proposal_id AS quest, a.title, (SELECT t.result FROM agent_tasks t WHERE t.run_id = r.id ORDER BY t.stage DESC, t.id DESC LIMIT 1) AS summary
         FROM agent_runs r JOIN agent_pipelines p ON p.id = r.pipeline_id JOIN archive_quests q ON q.task_id = CAST(substr(p.slug, 6) AS INTEGER) JOIN agent_proposals a ON a.id = q.proposal_id
        WHERE p.slug LIKE 'goal-%' AND r.status = 'done' AND r.verdict = 'reached' AND r.updated_at >= ? AND q.done_at IS NULL AND q.goal IN ('', 'none')`,
    )
    .all(since) as { quest: number; title: string; summary: string | null }[];
  for (const q of reached) {
    const why = goalVerdict(q.summary ?? '')?.why || 'итог цели говорит: достигнута';
    if (ctx.actions.systemChange('mech.quest.close', { quest: q.quest, title: truncate(q.title, 200), why: truncate(why, 400) }) !== null) out.closed.push(q.quest);
  }
  return out;
}
