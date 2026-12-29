/**
 * What may be done to the office from outside it (a terminal, the assistant, another module): every change is a proposal
 * with a checked payload, and the ones that undo themselves say how.
 */
import { z } from 'zod';
import { zHttpUrl } from '@shared/schemas';
import { truncate } from '@shared/text';
import { type ActionKind, defineAction } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { painActions } from './cardinal/pain-steps';
import { questAutostartActions } from './cardinal/quest-autostart';
import { questGoalActions } from './cardinal/quest-goals';
import { repairActions } from './cardinal/repair-steps';
import { risingBarActions } from './cardinal/rising-bar';
import { archiveOf, queueSieve, selfdevOn } from './cardinal/system-learning';
import { treeActions } from './cardinal/tree-growth';
import { nightPrepActions } from './mail/night-prep';
import { pictureAskActions } from './mail/picture-ask';
import { WORK_KINDS, type WorkKind } from './run/dispatch';
import { engineActions } from './run/engine-actions';
import { parsePlan } from './run/recipes/plan';
import { agentsService } from './services';

export function actionKinds(ctx: AppContext): ActionKind[] {
  const svc = agentsService(ctx);
  // a proposal may name the agent by its slug or by the name people see («Автор писем · США 2»): both are the agent
  const agentByWord = (word: string) => {
    const w = word.trim().toLowerCase();
    return svc.overview().find((a) => a.slug.toLowerCase() === w) ?? svc.overview().find((a) => a.name.trim().toLowerCase() === w);
  };
  // the archive of S3X://SYSTEM from a terminal: a find goes in as raw and the sieve judges it like the scout's own
  const addFind = (p: { title: string; what: string; url: string; benefit?: string; date?: string; sources?: string[]; from?: string }): { id: number; fresh: boolean; text: string } => {
    const r = archiveOf(ctx).add({ title: p.title, what: p.what, url: p.url, benefit: p.benefit ?? '', date: p.date ?? '', sources: p.sources ?? [], topic: 'из терминала' }, { foundBy: p.from?.trim() ? `terminal:${p.from.trim().toLowerCase()}` : 'reverse' });
    if (!r.fresh) return { ...r, text: `уже в архиве: #${r.id}` };
    const sieve = selfdevOn(svc) ? queueSieve(ctx, svc) : null;
    return { ...r, text: `в архив (сырьё): #${r.id}${sieve ? `; сито получило задачу #${sieve}` : ''}` };
  };
  const settleCard = (p: { item: number; how: 'taken' | 'dropped'; note: string; from: string }): string => {
    if (!archiveOf(ctx).settle(p.item, p.how, `${p.note} (${p.from.toLowerCase()})`)) throw new Error(`#${p.item} — не знание: ответ нужен только слоям «знание» и «правило»`);
    ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
    return `знание #${p.item}: ${p.how === 'taken' ? 'в деле' : 'не нужно'} — ${truncate(p.note, 160)}`;
  };
  // done in a terminal: a quest with the owner's «да», or (since 22.12) one still waiting that a terminal found already
  // done — then it is closed as «уже сделано» with what shows it, and the undo puts it back on the Altar
  const finishQuest = (p: { quest: number; note: string; from?: string }): { message: string; prev: string } => {
    const q = ctx.db.prepare("SELECT q.who, q.done_at AS doneAt, p.status, p.title FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id WHERE q.proposal_id = ?").get(p.quest) as
      | { who: string; doneAt: string | null; status: string; title: string }
      | undefined;
    if (!q) throw new Error(`нет квеста #${p.quest} (archive_quests)`);
    if (q.doneAt) throw new Error(`квест #${p.quest} уже закрыт`);
    if (q.who === 'lesson') throw new Error(`#${p.quest} — урок, не квест: его решают ключи и ты`);
    if (q.status === 'dismissed') throw new Error(`квест #${p.quest} снят владельцем`);
    const from = p.from?.trim().toLowerCase() ?? '';
    const early = q.status === 'proposed';
    if (early && from !== 'llivel' && from !== 'eye') throw new Error(`квест #${p.quest} ждёт «да»: закрыть его без «да» может только терминал (from: llivel или eye), если он уже сделан`);
    const by = from ? ` (${from})` : '';
    if (early) ctx.db.prepare("UPDATE agent_proposals SET status = 'approved' WHERE id = ?").run(p.quest);
    ctx.db
      .prepare('UPDATE archive_quests SET done_at = ?, note = ?, closed_by = ? WHERE proposal_id = ?')
      .run(ctx.clock.now().toISOString(), truncate(`${early ? 'уже сделано, закрыт без «да»: ' : ''}${p.note}${by}`, 1000), early ? 'terminal' : '', p.quest);
    return { message: `квест #${p.quest} ${early ? 'закрыт как уже сделанный' : 'сделан'}: ${truncate(q.title, 120)}`, prev: q.status };
  };
  // the owner's answer to a quest, given by a terminal he asked to answer for him (22.12): the same path as his click on
  // the Altar, with why in the quest's record; the undo puts it back to waiting (an office goal not started is removed)
  const decideQuest = (p: { quest: number; approve: boolean; why: string; from: string }): { message: string; task: number | null } => {
    const q = ctx.db.prepare('SELECT q.who, p.status, p.title FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id WHERE q.proposal_id = ?').get(p.quest) as
      | { who: string; status: string; title: string }
      | undefined;
    if (!q) throw new Error(`нет квеста #${p.quest} (archive_quests)`);
    if (q.who === 'lesson') throw new Error(`#${p.quest} — урок: его решают ключи и ты`);
    if (q.status !== 'proposed') throw new Error(`квест #${p.quest} уже решён`);
    const from = p.from.trim().toLowerCase();
    if (from !== 'llivel' && from !== 'eye') throw new Error('ответить за владельца может только терминал (from: llivel или eye)');
    const task = svc.ownerDesk.proposalAct(p.quest, p.approve);
    ctx.db.prepare("UPDATE agent_proposals SET why = trim(why || ' · ' || ?) WHERE id = ?").run(truncate(`ответ терминала (${from}) за тебя: ${p.approve ? 'да' : 'нет'} — ${p.why}`, 400), p.quest);
    return { message: `квест #${p.quest}: ${p.approve ? 'да' : 'нет'} (${from} за тебя)${task ? `; цель Офису — задача #${task.id}` : ''}`, task: task?.id ?? null };
  };
  const setSelfdev = (on: boolean): string => {
    svc.setMeta('selfdev', on ? '1' : '0');
    return on ? 'саморазвитие S3X://SYSTEM включено: разведчик, сито и квесты работают' : 'стоп саморазвитию: разведчик, сито и квесты стоят, остальной Офис работает';
  };
  const isAuto = (word: string): boolean => !word.trim() || /^(auto|авто|s3x|s3x:\/\/system|система)$/i.test(word.trim());
  // where a task came from: a terminal names itself («llivel», «eye»); REVERSE's own proposals leave it empty
  const originOf = (from: string | undefined): string => (from?.trim() ? `terminal:${from.trim().toLowerCase()}` : '');
  const placeTask = (p: { agent: string; title: string; brief: string; kind?: WorkKind; from?: string }): { id: number; text: string } => {
    if (isAuto(p.agent)) {
      const hq = agentByWord('llivel');
      if (!hq) throw new Error('нет штаба (Лливель) в офисе');
      const title = /^цель[:\s]/i.test(p.title) ? p.title : `Цель: ${p.title}`;
      const t = svc.createTask(hq.id, title, p.brief, { kind: 'plan', origin: originOf(p.from) });
      return { id: t.id, text: `цель #${t.id}: штаб S3X://SYSTEM составит план и раздаст агентам (итог: office_job ${t.id})` };
    }
    const target = agentByWord(p.agent);
    if (!target) throw new Error(`нет агента «${p.agent}»; есть: ${svc.overview().map((a) => a.slug).join(', ')}`);
    const t = svc.createTask(target.id, p.title, p.brief, { ...(p.kind ? { kind: p.kind } : {}), origin: originOf(p.from) });
    return { id: t.id, text: `задача #${t.id} для «${target.name}»` };
  };
  /**
   * A plan written outside the office goes through the same rules as the headquarters' own (parsePlan): known agents
   * only, not the office's keepers, at most six stages, and a stage that prepares something for outside only last.
   */
  const launchPlan = (p: { goal: string; steps: { agent: string; title: string; brief?: string }[]; context?: string; from?: string }): { goalId: number; runId: number; text: string } => {
    const team = svc.overview();
    const slugOf = (word: string): string => agentByWord(word)?.slug ?? word.trim().toLowerCase();
    const { steps, dropped } = parsePlan(
      JSON.stringify(p.steps.map((st) => ({ ...st, agent: slugOf(st.agent) }))),
      new Set(team.map((a) => a.slug)),
      new Set(team.filter((a) => a.outbound).map((a) => a.slug)),
    );
    if (steps.length === 0) throw new Error(`в плане не осталось стадий${dropped.length ? `: убраны ${dropped.join(', ')}` : ''}`);
    const hq = agentByWord('llivel');
    if (!hq) throw new Error('нет штаба (Лливель) в офисе');
    const goal = p.goal.replace(/^цель[:\s]+/i, '').trim();
    const by = p.from?.trim() ? ` (${p.from.trim()})` : '';
    const t = svc.createTask(hq.id, `Цель: ${goal}`, [p.context ?? '', `План прислан из терминала${by}.`].filter(Boolean).join('\n\n'), { kind: 'plan', origin: originOf(p.from) });
    svc.setTaskState(
      t.id,
      'done',
      `План из терминала${by}: ${steps.length} стад.${dropped.length ? `; убраны: ${dropped.join(', ')}` : ''}\n\n${steps.map((st, i) => `${i + 1}. ${st.agent}: ${st.title}`).join('\n')}`,
    );
    const runId = svc.startPlan(t.id, goal, steps, p.context ?? '');
    return { goalId: t.id, runId, text: `цель #${t.id}: конвейер #${runId}, ${steps.length} стад.${dropped.length ? ` (убраны: ${dropped.join(', ')})` : ''}; итог: office_job ${t.id}` };
  };
  return [
    defineAction({
      kind: 'agent.task',
      module: 'agents',
      outbound: false,
      assistant: true,
      // no agent (or «auto») = S3X://SYSTEM decides: the task becomes a goal for the headquarters, which plans and hands out
      schema: z.object({
        agent: z
          .string()
          .trim()
          .max(40)
          .default('')
          .describe("the agent's slug or name (office_agents lists them); empty or 'auto' = S3X://SYSTEM's headquarters plans the goal and hands it out"),
        title: z.string().trim().min(1).max(200),
        brief: z.string().max(4000).default(''),
        kind: z.enum(WORK_KINDS).optional().describe('kind of work, when the title does not say it: picks the engines and the Claude model'),
        from: z.string().trim().max(20).default('').describe("who sends it from a terminal: 'llivel' or 'eye'; kept as the task's origin"),
      }),
      describe: (p) => ({ title: isAuto(p.agent) ? `Цель для S3X://SYSTEM: ${truncate(p.title, 80)}` : `Задача агенту «${p.agent}»: ${truncate(p.title, 80)}`, preview: p.brief }),
      execute: (p) => `поставлена ${placeTask(p).text}`,
      autonomy: {
        level: 1,
        run: (p) => {
          const placed = placeTask(p);
          return { message: placed.text, undo: { taskId: placed.id } };
        },
        undo: (data) => {
          const { taskId } = data as { taskId: number };
          return svc.deleteQueuedTask(taskId) ? `задача #${taskId} снята` : `задача #${taskId} уже в работе, не снимаю`;
        },
      },
    }),
    defineAction({
      kind: 'agent.plan',
      module: 'agents',
      outbound: false,
      assistant: true,
      // the terminal's way into the same conveyor: Llivel or the Eye wrote the plan, the headquarters only runs it
      schema: z.object({
        goal: z.string().trim().min(1).max(300),
        steps: z
          .array(z.object({ agent: z.string().trim().min(1).max(40), title: z.string().trim().min(1).max(200), brief: z.string().max(2000).default('') }))
          .min(1)
          .max(6)
          .describe("the stages in order; each stage gets the previous one's result; known agents only, not the office's keepers; a stage that prepares something for outside only last (it still waits for the owner's yes)"),
        context: z.string().max(4000).default('').describe('what every stage should know'),
        from: z.string().trim().max(20).default('').describe("who sends it from a terminal: 'llivel' or 'eye'"),
      }),
      describe: (p) => ({ title: `План для S3X://SYSTEM: ${truncate(p.goal, 80)} (${p.steps.length} стад.)`, preview: p.steps.map((st, i) => `${i + 1}. ${st.agent}: ${st.title}`).join('\n') }),
      execute: (p) => launchPlan(p).text,
      autonomy: {
        level: 1,
        run: (p) => {
          const launched = launchPlan(p);
          return { message: launched.text, undo: { runId: launched.runId } };
        },
        undo: (data) => {
          const { runId } = data as { runId: number };
          return svc.cancelRun(runId) ? `конвейер #${runId} снят` : `конвейер #${runId} уже в работе, не снимаю`;
        },
      },
    }),
    defineAction({
      kind: 'archive.add',
      module: 'agents',
      outbound: false,
      assistant: true,
      // a terminal brings a find: it goes in as raw, and the sieve judges it like the scout's own (archive.ts)
      schema: z.object({
        title: z.string().trim().min(1).max(200),
        what: z.string().trim().min(1).max(1200).describe('the fact itself, in 1–3 sentences'),
        url: zHttpUrl.describe('where it is written: the sieve trusts an official source, or two different sites'),
        benefit: z.string().trim().max(400).default('').describe('how it can help S3X://SYSTEM'),
        date: z.string().trim().max(40).default(''),
        sources: z.array(zHttpUrl).max(5).default([]).describe('other pages saying the same'),
        from: z.string().trim().max(20).default('').describe("who brings it from a terminal: 'llivel' or 'eye'"),
      }),
      describe: (p) => ({ title: `В архив S3X://SYSTEM: ${truncate(p.title, 80)}`, preview: `${p.what}\n${p.url}` }),
      execute: (p) => addFind(p).text,
      autonomy: {
        level: 1,
        run: (p) => {
          const r = addFind(p);
          return { message: r.text, undo: { id: r.id, fresh: r.fresh } };
        },
        undo: (data) => {
          const { id, fresh } = data as { id: number; fresh: boolean };
          if (!fresh) return `находка #${id} была в архиве и раньше: не трогаю`;
          return archiveOf(ctx).remove(id) ? `находка #${id} убрана из архива` : `находку #${id} уже проверило сито: не убираю`;
        },
      },
    }),
    defineAction({
      kind: 'archive.settle',
      module: 'agents',
      outbound: false,
      assistant: true,
      // a terminal answers a knowledge card: most cards are about REVERSE's own code, which no agent of the office changes
      schema: z.object({
        item: z.number().int().positive().describe('the card id (archive_items), of the layer «знание» or «правило»'),
        how: z.enum(['taken', 'dropped']).describe('taken = it changed REVERSE; dropped = held against the code and not needed'),
        note: z.string().trim().min(1).max(400).describe('taken: the commit and the file; dropped: why not'),
        from: z.string().trim().max(20).describe("who answers: 'llivel' or 'eye'"),
      }),
      describe: (p) => ({ title: `Знание #${p.item}: ${p.how === 'taken' ? 'в деле' : 'не нужно'}`, preview: p.note }),
      execute: (p) => settleCard(p),
      autonomy: {
        level: 1,
        run: (p) => ({ message: settleCard(p), undo: { item: p.item } }),
        undo: (data) => {
          const { item } = data as { item: number };
          archiveOf(ctx).unsettle(item);
          return `знание #${item} снова ждёт ответа`;
        },
      },
    }),
    defineAction({
      kind: 'archive.quest_done',
      module: 'agents',
      outbound: false,
      assistant: true,
      // a quest the owner approved, done in a terminal (code of REVERSE): the mark closes it in archive_quests
      schema: z.object({
        quest: z.number().int().positive().describe('the quest id (archive_quests): with the owner\'s «да», or still waiting when a terminal (from: llivel/eye) finds it already done'),
        note: z.string().trim().min(1).max(1000).describe('what was done: commit, files, how it was checked'),
        from: z.string().trim().max(20).default('').describe("who did it: 'llivel' or 'eye'"),
      }),
      describe: (p) => ({ title: `Квест #${p.quest} сделан`, preview: p.note }),
      execute: (p) => finishQuest(p).message,
      autonomy: {
        level: 1,
        run: (p) => {
          const r = finishQuest(p);
          return { message: r.message, undo: { quest: p.quest, prev: r.prev } };
        },
        undo: (data) => {
          const { quest, prev } = data as { quest: number; prev?: string };
          if (prev) ctx.db.prepare('UPDATE agent_proposals SET status = ? WHERE id = ?').run(prev, quest);
          ctx.db.prepare("UPDATE archive_quests SET done_at = NULL, note = '', closed_by = '' WHERE proposal_id = ?").run(quest);
          return `квест #${quest} снова открыт`;
        },
      },
    }),
    defineAction({
      kind: 'archive.quest_decide',
      module: 'agents',
      outbound: false,
      assistant: true,
      // the owner asked a terminal to answer the Altar's quests for him: «да» or «нет» with why, journaled, undone in the journal
      schema: z.object({
        quest: z.number().int().positive().describe('the quest id (archive_quests), still waiting'),
        approve: z.boolean().describe('true = «да», false = «нет»'),
        why: z.string().trim().min(1).max(300).describe('why this answer, in one line'),
        from: z.string().trim().max(20).describe("who answers: 'llivel' or 'eye'"),
      }),
      describe: (p) => ({ title: `Квест #${p.quest}: ${p.approve ? 'да' : 'нет'} за владельца`, preview: p.why }),
      execute: (p) => decideQuest(p).message,
      autonomy: {
        level: 2,
        run: (p) => {
          const r = decideQuest(p);
          return { message: r.message, undo: { quest: p.quest, task: r.task } };
        },
        undo: (data) => {
          const { quest, task } = data as { quest: number; task: number | null };
          if (task) svc.deleteQueuedTask(task);
          ctx.db.prepare("UPDATE agent_proposals SET status = 'proposed' WHERE id = ?").run(quest);
          ctx.db.prepare('UPDATE archive_quests SET task_id = NULL WHERE proposal_id = ?').run(quest);
          ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
          return `квест #${quest} снова ждёт тебя на Алтаре`;
        },
      },
    }),
    ...painActions(ctx),
    ...questGoalActions(ctx),
    ...questAutostartActions(ctx, svc),
    ...risingBarActions(ctx),
    ...treeActions(ctx),
    ...repairActions(ctx),
    ...nightPrepActions(ctx),
    ...pictureAskActions(ctx),
    ...engineActions(ctx),
    defineAction({
      kind: 'system.selfdev',
      module: 'agents',
      outbound: false,
      assistant: true,
      // the owner's admin switch over self-development: stopping runs at once, starting
      // again waits for his click, so a terminal can never switch the learning back on by itself
      schema: z.object({ on: z.boolean().describe('true: the scout, the sieve and the quests work; false: «стоп саморазвитию», the rest of the office works on') }),
      describe: (p) => ({ title: p.on ? 'Включить саморазвитие S3X://SYSTEM' : 'Стоп саморазвитию S3X://SYSTEM', preview: 'Разведчик, сито и квесты. Остальной Офис не меняется.' }),
      execute: (p) => setSelfdev(p.on),
      autonomy: {
        level: 1,
        allows: (p) => !p.on,
        run: (p) => {
          const was = selfdevOn(svc);
          return { message: setSelfdev(p.on), undo: { was } };
        },
        undo: (data) => setSelfdev((data as { was: boolean }).was),
      },
    }),
  ];
}
