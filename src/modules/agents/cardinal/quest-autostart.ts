import { z } from 'zod';
import { defineAction, type ActionKind } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { hasTable } from '@main/db/util';
import { toDayKey } from '@shared/dates';
import { truncate } from '@shared/text';
import type { AgentsService } from '../service';
import { systemDrives } from './drives';
import { trustLadder } from './trust';

/**
 * The office takes a cheap quest by itself (the mechanic «Офис берёт дешёвый квест сам», 22.12; graduated autonomy:
 * narrow, reversible, low-risk work goes ahead with notice and undo, the rest waits for the owner). A quest for the
 * office that waited a day with no answer, runs on the free engines (its price names at most two Claude requests) and
 * finds the energy budget not short is approved as the owner's click would: it becomes a goal for the headquarters.
 * One a day. Its letters, if any, still wait for the owner; nothing goes outside by this. An undone start is not
 * started again, and while any start was undone in the last two weeks the office takes none by itself (earned trust).
 * How many a day is the office's own trust (trust.ts): none while no agent earned a step by work taken further, one
 * when some did, two when half of the working agents reached «внутренние дела сам».
 */
export const AUTOSTART = { waitHours: 24, maxClaude: 2, energyBelow: 0.5, distrustDays: 14 } as const;

/** Quests a day the office may take by itself, by the trust its agents earned (owner's autonomy level as the ceiling). */
export function autostartPerDay(ctx: AppContext, now: Date): { n: number; why: string } {
  const ladder = trustLadder(ctx.db, now, ctx.settings.get().reverse.autonomy);
  const one = ladder.filter((r) => r.level >= 1).length;
  const two = ladder.filter((r) => r.level >= 2).length;
  if (!one) return { n: 0, why: 'ни один агент ещё не заработал ступень делом' };
  if (ladder.length && two * 2 >= ladder.length) return { n: 2, why: `у ${two} из ${ladder.length} агентов ступень «внутренние дела сам»` };
  return { n: 1, why: `ступень доверия есть у ${one} из ${ladder.length} агентов` };
}

/** Claude requests a quest's price names at most; null = the price does not say it is cheap. */
export function claudeCost(brief: string): number | null {
  const price = /^Цена:(.*)$/im.exec(brief)?.[1] ?? '';
  if (!price) return null;
  const counts = [...price.matchAll(/(\d+)(?:\s*[–-]\s*(\d+))?\s*запрос/gi)].map((m) => Number(m[2] ?? m[1]));
  const hours = /(\d+)(?:\s*[–-]\s*(\d+))?\s*час/i.test(price);
  if (counts.length) return Math.max(...counts);
  return /бесплатн/i.test(price) && !hours ? 0 : null;
}

const NOT_AGAIN = (id: number): string => `quest.autostart.no.${id}`;

export function questAutostartActions(ctx: AppContext, svc: AgentsService): ActionKind[] {
  return [
    defineAction({
      kind: 'mech.questgo.start',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ quest: z.number().int().positive(), title: z.string().max(200), why: z.string().max(300) }),
      describe: (p) => ({ title: `Офис взял квест #${p.quest} сам`, preview: `${p.title} — ${p.why}` }),
      execute: (p) => p.why,
      autonomy: {
        level: 4,
        run: (p) => {
          const task = svc.ownerDesk.proposalAct(p.quest, true);
          ctx.db.prepare("UPDATE agent_proposals SET why = trim(why || ' · ' || ?) WHERE id = ?").run(truncate(`взят Офисом сам: ${p.why}`, 300), p.quest);
          return { message: `Офис взял квест #${p.quest} сам${task ? `: цель — задача #${task.id}` : ''}`, undo: { quest: p.quest, task: task?.id ?? null } };
        },
        undo: (data) => {
          const { quest, task } = data as { quest: number; task: number | null };
          if (task) svc.deleteQueuedTask(task);
          ctx.db.prepare("UPDATE agent_proposals SET status = 'proposed' WHERE id = ?").run(quest);
          ctx.db.prepare('UPDATE archive_quests SET task_id = NULL WHERE proposal_id = ?').run(quest);
          ctx.state.set(NOT_AGAIN(quest), '1');
          ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
          return `квест #${quest} снова ждёт тебя; сам Офис его больше не возьмёт`;
        },
      },
    }),
  ];
}

/** The pass (with the stall guard, every 15 minutes): at most one cheap office quest a day. Returns how many it took. */
export function questAutostartPass(ctx: AppContext, now: Date): number {
  if (!ctx.settings.get().reverse.mechanics.questAutostart) return 0;
  if (!hasTable(ctx.db, 'archive_quests') || !hasTable(ctx.db, 'agent_proposals')) return 0;
  const day = toDayKey(now);
  const allowed = autostartPerDay(ctx, now);
  if (Number(ctx.state.get(`quest.autostart.${day}`) ?? 0) >= allowed.n) return 0;
  // earned trust: an undone start in the last two weeks stops the office taking quests by itself
  const since = new Date(now.getTime() - AUTOSTART.distrustDays * 86_400_000).toISOString();
  if (ctx.db.prepare("SELECT 1 FROM decision_journal WHERE kind = 'mech.questgo.start' AND status = 'undone' AND at >= ? LIMIT 1").get(since)) return 0;
  const waited = new Date(now.getTime() - AUTOSTART.waitHours * 3_600_000).toISOString();
  const rows = ctx.db
    .prepare(
      `SELECT p.id, p.title, p.brief FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id
        WHERE q.who = 'office' AND p.status = 'proposed' AND q.done_at IS NULL AND q.created_at <= ? ORDER BY q.created_at DESC`,
    )
    .all(waited) as { id: number; title: string; brief: string }[];
  const pick = rows.find((r) => {
    const cost = claudeCost(r.brief);
    return cost !== null && cost <= AUTOSTART.maxClaude && !ctx.state.get(NOT_AGAIN(r.id));
  });
  if (!pick) return 0;
  const energy = systemDrives(ctx.db, now).find((d) => d.id === 'energy');
  if (energy?.deficit != null && energy.deficit >= AUTOSTART.energyBelow) return 0;
  const cost = claudeCost(pick.brief)!;
  const why = `дешёвый (${cost ? `до ${cost} запросов Claude` : 'только бесплатные движки'}), ждал тебя сутки, энергии хватает; доверие Офиса: ${allowed.why}`;
  if (ctx.actions.systemChange('mech.questgo.start', { quest: pick.id, title: truncate(pick.title, 200), why }) === null) return 0;
  ctx.state.set(`quest.autostart.${day}`, String(Number(ctx.state.get(`quest.autostart.${day}`) ?? 0) + 1));
  return 1;
}
