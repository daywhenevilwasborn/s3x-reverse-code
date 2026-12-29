/**
 * The trust ladder, per agent and kind of action. An office agent earns
 * autonomy in internal, reversible things by a run of clean tasks and loses it at the first mistake:
 *
 *   a clean task  — one whose work was taken further: a letter of it went out, a find passed the sieve, a proposal was
 *                   approved, code applied it with an effect, the owner said «хорошо» (taken-further.ts). A task that
 *                   only finished, with nobody downstream to say, neither counts nor breaks (since 22.12: before, every
 *                   finished task counted, and the ladder grew on silence);
 *   a break       — a failed task, the owner's «плохо» on a task, the owner rejecting or undoing the agent's action;
 *   steps         — 10 clean tasks in a row → level 1 (drafts: a task, a note), 30 → 2, 60 → 3, 100 → 4;
 *   a kind        — the owner rejected or undid this agent's action of that kind in 14 days → 0 for that kind.
 *
 * The owner's autonomy level (settings) stays the ceiling, and outbound actions never reach the autopilot (core/actions.ts).
 * What a terminal says for the owner (OWNER_WORDS) no agent does by itself at any level.
 * Letters the reviewer took off are not breaks: a writer's letters go out only by the owner's «да» anyway.
 */
import type { Db } from '@main/db/connection';
import { nowIso, type Clock } from '@main/core/clock';
import type { AgentTrust } from '@main/core/actions';
import { hasTable } from '@main/db/util';
import { fatesOf } from './taken-further';
import { OWNER_BAD } from './owner-bad';

export const TRUST_STEPS: readonly { level: number; streak: number }[] = [
  { level: 1, streak: 10 },
  { level: 2, streak: 30 },
  { level: 3, streak: 60 },
  { level: 4, streak: 100 },
];
export const KIND_BREAK_DAYS = 14;
const DAY = 86_400_000;

export const TRUST_TITLE = ['под присмотром', 'черновики сам', 'внутренние дела сам', 'правит записи сам', 'полное доверие внутри'] as const;

export interface Trust {
  /** clean tasks in a row, newest back to the last break */
  streak: number;
  /** the level earned by the streak (before the owner's ceiling and a kind's break) */
  level: number;
  /** clean tasks still needed for the next step; null at the top */
  next: number | null;
  /** what ended the last streak, when known */
  broke: string | null;
}

export function trustOf(db: Db, agentId: number): Trust {
  const lastBreak = hasTable(db, 'agent_trust_breaks')
    ? (db.prepare('SELECT why, at FROM agent_trust_breaks WHERE agent_id = ? ORDER BY at DESC, id DESC LIMIT 1').get(agentId) as { why: string; at: string } | undefined)
    : undefined;
  const tasks = fatesOf(db, lastBreak?.at ?? '', agentId, 300);
  const failed = new Set(
    (db.prepare("SELECT id FROM agent_tasks WHERE agent_id = ? AND status = 'failed' AND updated_at > ?").all(agentId, lastBreak?.at ?? '') as { id: number }[]).map((r) => r.id),
  );
  const bad = new Set(
    (db.prepare(`SELECT f.task_id AS id FROM agent_feedback f WHERE f.agent_id = ? AND f.task_id IS NOT NULL AND ${OWNER_BAD('f')}`).all(agentId) as { id: number }[]).map((r) => r.id),
  );
  let streak = 0;
  let broke: string | null = null;
  for (const t of tasks) {
    if (failed.has(t.id)) {
      broke = `задача #${t.id} сорвалась`;
      break;
    }
    if (bad.has(t.id)) {
      broke = `«плохо» от владельца на задаче #${t.id}`;
      break;
    }
    if (t.fate === 'taken') streak += 1;
  }
  if (!broke && lastBreak) broke = lastBreak.why;
  const earned = TRUST_STEPS.filter((s) => streak >= s.streak);
  const level = earned.length ? earned[earned.length - 1]!.level : 0;
  const up = TRUST_STEPS.find((s) => s.level === level + 1);
  return { streak, level, next: up ? up.streak - streak : null, broke };
}

/**
 * Words the terminals pass on for the owner: an answer to a quest or a card, a rule taken out or reworded, an engine tried
 * or given another model, the learning stopped. No
 * streak gives an office agent these: it could approve its own quest or take out the very rule that binds it (seen
 * 23.12, before any agent did). From an agent they always wait for his click.
 */
const OWNER_WORDS: ReadonlySet<string> = new Set(['gigs.answer', 'gigs.sent', 'habitat.rule_drop', 'habitat.rule_text', 'agents.engine_model', 'agents.engine_trial', 'archive.quest_decide', 'archive.quest_done', 'archive.settle', 'system.selfdev']);

/** The level an agent has for one kind of action: the ladder's, or 0 after a recent break on that very kind. */
export function trustLevel(db: Db, agentId: number, kind: string, now: Date): number {
  if (OWNER_WORDS.has(kind)) return 0;
  if (hasTable(db, 'agent_trust_breaks')) {
    const since = new Date(now.getTime() - KIND_BREAK_DAYS * DAY).toISOString();
    const recent = db.prepare('SELECT 1 FROM agent_trust_breaks WHERE agent_id = ? AND kind = ? AND at >= ? LIMIT 1').get(agentId, kind, since);
    if (recent) return 0;
  }
  return trustOf(db, agentId).level;
}

/** The hook the action queue calls (core/actions.ts). */
export function agentTrust(db: Db, clock: Clock): AgentTrust {
  return {
    level: (agentId, kind) => trustLevel(db, agentId, kind, clock.now()),
    broke: (agentId, kind, why) => {
      if (hasTable(db, 'agent_trust_breaks')) db.prepare('INSERT INTO agent_trust_breaks (agent_id, kind, why, at) VALUES (?, ?, ?, ?)').run(agentId, kind, why, nowIso(clock));
    },
  };
}

export interface TrustRow {
  agent: string;
  streak: number;
  level: number;
  /** the level after the owner's ceiling */
  effective: number;
  next: number | null;
  broke: string | null;
  /** the effective step in words */
  title: string;
}

/** The ladder of the agents that worked in 30 days, highest first: the Quality screen's block. */
export function trustLadder(db: Db, now: Date, ownerLevel: number): TrustRow[] {
  const since = new Date(now.getTime() - 30 * DAY).toISOString();
  const agents = db
    .prepare("SELECT DISTINCT a.id, a.name FROM agents a JOIN agent_tasks t ON t.agent_id = a.id WHERE t.engine_slot IS NOT NULL AND t.updated_at >= ? AND a.slug NOT IN ('llivel', 'eye')")
    .all(since) as { id: number; name: string }[];
  return agents
    .map((a) => {
      const t = trustOf(db, a.id);
      const effective = Math.min(ownerLevel, t.level);
      return { agent: a.name, ...t, effective, title: TRUST_TITLE[effective] ?? '' };
    })
    .sort((x, y) => y.level - x.level || y.streak - x.streak);
}
