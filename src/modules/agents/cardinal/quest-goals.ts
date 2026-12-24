import { z } from 'zod';
import { defineAction, type ActionKind } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { truncate } from '@shared/text';
import { systemDrives, type Drive } from './drives';

/** how a quest whose work is REVERSE's own code begins: Llivel or the Eye do it in a terminal */
export const TERMINAL_QUEST = 'Квест для терминала: ';

/**
 * A quest closes itself (the mechanic «Квест закрывается сам», 22.12). Every quest of S3X://SYSTEM names what closes it:
 * a broken job that works again (`job:<id>`) or a deficit back at its set point (`drive:<id>`). Once its goal is
 * reached and has held a day, the quest is closed — even if it still waits for the owner's «да», because the work it
 * asked for is no longer needed. Each closing is a system change in the decision journal with its undo; an undone
 * closing turns the goal off, so the system does not close that quest again. Two waiting quests with one goal: the
 * older is taken off for the newer (`mech.quest.merge`, undone the same way).
 */
export const GOAL_HOLD_MS = 24 * 3_600_000;

export type Goal = { job: string } | { drive: string } | null;

export function parseGoal(goal: string): Goal {
  const m = /^(job|drive):(.+)$/.exec(goal.trim());
  if (!m) return null;
  return m[1] === 'job' ? { job: m[2]! } : { drive: m[2]! };
}

/**
 * What closes a quest, read from its text when the headquarters did not name it (the quests before 22.12):
 * a job of job_health named by its id or by the name in its label's brackets («Google CrUX»), else the deficit the
 * quest says it aims at («(дефицит: Связность: …»). A job wins: a quest that fixes a job is closed by the job.
 */
export function goalFromText(db: Db, text: string, drives: readonly Pick<Drive, 'id' | 'title'>[]): string {
  const t = text.toLowerCase();
  if (hasTable(db, 'job_health')) {
    const jobs = db.prepare('SELECT job, label FROM job_health').all() as { job: string; label: string }[];
    for (const j of jobs) {
      const names = [j.job, ...[...j.label.matchAll(/\(([^()]{4,60})\)/g)].map((m) => m[1]!)].map((n) => n.toLowerCase().trim());
      if (names.some((n) => n.length >= 4 && new RegExp(`(^|[^\\p{L}\\p{N}.])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(t))) return `job:${j.job}`;
    }
  }
  const aim = /\(дефицит:\s*([^:(]+?)\s*:/i.exec(text)?.[1]?.toLowerCase();
  const drive = aim ? drives.find((d) => d.title.toLowerCase() === aim) : undefined;
  return drive ? `drive:${drive.id}` : 'none';
}

/** A goal the headquarters named, kept only when it names something that exists. */
export function checkedGoal(db: Db, goal: string, drives: readonly Pick<Drive, 'id'>[]): string {
  const g = parseGoal(goal);
  if (!g) return '';
  if ('job' in g) return hasTable(db, 'job_health') && db.prepare('SELECT 1 FROM job_health WHERE job = ?').get(g.job) ? `job:${g.job}` : '';
  return drives.some((d) => d.id === g.drive) ? `drive:${g.drive}` : '';
}

export function questGoalActions(ctx: AppContext): ActionKind[] {
  return [
    defineAction({
      kind: 'mech.quest.close',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ quest: z.number().int().positive(), title: z.string().max(200), why: z.string().min(1).max(400) }),
      describe: (p) => ({ title: `Квест #${p.quest} закрыт сам: цель достигнута`, preview: `${p.title} — ${p.why}` }),
      execute: (p) => p.why,
      autonomy: {
        level: 4,
        run: (p) => {
          const prev = (ctx.db.prepare('SELECT status FROM agent_proposals WHERE id = ?').get(p.quest) as { status: string } | undefined)?.status ?? 'proposed';
          const at = ctx.clock.now().toISOString();
          ctx.db.prepare("UPDATE agent_proposals SET status = 'approved' WHERE id = ?").run(p.quest);
          ctx.db.prepare("UPDATE archive_quests SET done_at = ?, closed_by = 'goal', note = ? WHERE proposal_id = ?").run(at, truncate(`цель достигнута сама: ${p.why}`, 1000), p.quest);
          ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
          return { message: `квест #${p.quest} закрыт сам: ${p.why}`, undo: { quest: p.quest, prev } };
        },
        undo: (data) => {
          const { quest, prev } = data as { quest: number; prev: string };
          ctx.db.prepare('UPDATE agent_proposals SET status = ? WHERE id = ?').run(prev, quest);
          // the owner said the goal was not the point: this quest is not closed by code again
          ctx.db.prepare("UPDATE archive_quests SET done_at = NULL, closed_by = '', note = '', goal = 'off', goal_seen_at = NULL WHERE proposal_id = ?").run(quest);
          ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
          return `квест #${quest} снова открыт; сам он больше не закроется`;
        },
      },
    }),
    defineAction({
      kind: 'mech.quest.merge',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ quest: z.number().int().positive(), by: z.number().int().positive(), title: z.string().max(200) }),
      describe: (p) => ({ title: `Квест #${p.quest} снят: его заменил #${p.by} с той же целью`, preview: p.title }),
      execute: (p) => p.title,
      autonomy: {
        level: 4,
        run: (p) => {
          ctx.db.prepare("UPDATE agent_proposals SET status = 'dismissed' WHERE id = ? AND status = 'proposed'").run(p.quest);
          ctx.db.prepare("UPDATE archive_quests SET done_at = ?, closed_by = 'merged', note = ? WHERE proposal_id = ?").run(ctx.clock.now().toISOString(), `заменён квестом #${p.by} с той же целью`, p.quest);
          ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
          return { message: `квест #${p.quest} снят: его заменил #${p.by}`, undo: { quest: p.quest } };
        },
        undo: (data) => {
          const { quest } = data as { quest: number };
          ctx.db.prepare("UPDATE agent_proposals SET status = 'proposed' WHERE id = ?").run(quest);
          ctx.db.prepare("UPDATE archive_quests SET done_at = NULL, closed_by = '', note = '', goal = 'off' WHERE proposal_id = ?").run(quest);
          ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
          return `квест #${quest} снова ждёт тебя`;
        },
      },
    }),
  ];
}

interface OpenQuest {
  id: number;
  status: string;
  title: string;
  why: string;
  goal: string;
  seen: string | null;
  at: string;
}

/** Whether a goal is reached now, and in words what shows it; null = not reached. */
function reached(db: Db, goal: Goal, since: string, drive: (id: string) => Drive | undefined): string | null {
  if (!goal) return null;
  if ('job' in goal) {
    const j = db.prepare('SELECT label, ok, last_ok_at AS lastOk FROM job_health WHERE job = ?').get(goal.job) as { label: string; ok: number; lastOk: string | null } | undefined;
    return j && j.ok === 1 && j.lastOk && j.lastOk >= since ? `«${j.label}» снова работает` : null;
  }
  const d = drive(goal.drive);
  return d && d.deficit === 0 ? `${d.title} у уставки: ${d.value} при ${d.target}` : null;
}

/**
 * The mechanic's pass (every 15 minutes with the stall guard): the open quests' goals are read; a goal reached and held
 * a day closes its quest. Returns how many were closed.
 */
export function questGoalPass(ctx: AppContext, now: Date): number {
  if (!ctx.settings.get().reverse.mechanics.questGoals) return 0;
  if (!hasTable(ctx.db, 'archive_quests') || !hasTable(ctx.db, 'agent_proposals')) return 0;
  const open = ctx.db
    .prepare(
      `SELECT p.id, p.status, p.title, p.why, q.goal, q.goal_seen_at AS seen, q.created_at AS at FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id
        WHERE q.done_at IS NULL AND q.who IN ('office', 'terminal') AND p.status IN ('proposed', 'approved') AND q.goal NOT IN ('none', 'off')`,
    )
    .all() as OpenQuest[];
  if (!open.length) return 0;
  let drives: Drive[] | null = null;
  const allDrives = (): Drive[] => (drives ??= systemDrives(ctx.db, now));
  const drive = (id: string): Drive | undefined => allDrives().find((d) => d.id === id);
  const setGoal = ctx.db.prepare('UPDATE archive_quests SET goal = ? WHERE proposal_id = ?');
  const setSeen = ctx.db.prepare('UPDATE archive_quests SET goal_seen_at = ? WHERE proposal_id = ?');
  let closed = 0;
  for (const q of open)
    if (!q.goal) {
      q.goal = goalFromText(ctx.db, `${q.title}\n${q.why}`, allDrives());
      setGoal.run(q.goal, q.id);
    }
  // two quests still waiting for the owner with one goal: the newer one stays, the older is taken off (a newer quest
  // knows more); one the owner already said «да» to is never taken off
  const newest = new Map<string, number>();
  for (const q of open) if (parseGoal(q.goal)) newest.set(q.goal, Math.max(newest.get(q.goal) ?? 0, q.id));
  const merged = new Set<number>();
  for (const q of open) {
    const by = newest.get(q.goal);
    if (!by || by === q.id || q.status !== 'proposed') continue;
    if (ctx.actions.systemChange('mech.quest.merge', { quest: q.id, by, title: truncate(q.title, 200) }) !== null) merged.add(q.id);
  }
  for (const q of open) {
    if (q.goal === 'none' || merged.has(q.id)) continue;
    const why = reached(ctx.db, parseGoal(q.goal), q.at, drive);
    if (!why) {
      if (q.seen) setSeen.run(null, q.id);
      continue;
    }
    if (!q.seen) {
      setSeen.run(now.toISOString(), q.id);
      continue;
    }
    if (now.getTime() - Date.parse(q.seen) < GOAL_HOLD_MS) continue;
    if (ctx.actions.systemChange('mech.quest.close', { quest: q.id, title: truncate(q.title, 200), why: truncate(`${why}, держится с ${q.seen.slice(8, 10)}.${q.seen.slice(5, 7)}`, 400) }) !== null) closed += 1;
  }
  return closed;
}
