import { backgroundJobs } from '@main/core/jobs';
import { nightPrep, nightPrepActions } from './mail/night-prep';
import { pictureAskActions, pictureAskPass } from './mail/picture-ask';
import { letterDossier } from './mail/dossier';
import { sendsOutside } from '@main/core/team';
import { twitchStatus } from './twitch';
import { z } from 'zod';
import type { SecretKey } from '@shared/secrets';
import { truncate } from '@shared/text';
import { defineAction } from '@main/core/actions';
import { defineTool } from '@main/system/tool-types';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { vaultService } from '@modules/notes/api';
import { agentsContract } from './contract';
import { BridgeClient, readTurn } from './bridge';
import { webImage } from '@main/web/page';
import { join } from 'node:path';
import { registerProvider } from '@main/system/factory';
import { OfficeProvider } from './run/office-provider';
import { AgentRunner } from './run/runner';
import { AgentsService } from './service';
import { sharedListener, sharedVoice, stopSharedVoice, VoiceService } from './voice';
import { InboxService } from './mail/inbox';
import { OutboxService, type MailboxId } from './mail/outbox';
import { mailboxOfWriter } from './mail/outbox-types';
import { DeskError } from '@shared/ipc';
import { isSilent } from '@main/core/silence';
import { judgeSeries, type SeriesRun } from './cardinal/stall';
import { painActions, painPass } from './cardinal/pain-steps';
import { questGoalActions, questGoalPass } from './cardinal/quest-goals';
import { vaultCopyPass } from './cardinal/vault-copy';
import { goalRunsPass } from './cardinal/goal-runs';
import { questAutostartActions, questAutostartPass } from './cardinal/quest-autostart';
import { risingBarActions, risingBarPass } from './cardinal/rising-bar';
import { treeActions, treePass } from './cardinal/tree-growth';
import { walWatch } from '@main/db/wal-watch';
import { memorySleep } from './cardinal/memory-sleep';
import { repairActions, repairPass } from './cardinal/repair-steps';
import { REPAIR_WORD, type RepairStatus } from './cardinal/repair';
import { NOT_PLANNED, parsePlan } from './run/recipes/plan';
import { KIND_TITLE, ledger, WORK_KINDS, type WorkKind } from './run/dispatch';
import { DEPARTMENT_INFO, ROSTER } from './run/roster';
import { LAYER_TITLE, LAYERS, type Layer } from './cardinal/archive';
import { archiveOf, CARDINAL_SCOUT_TITLE, queueSieve, SCOUT_SLUG, scoutPick, selfdevOn } from './cardinal/system-learning';
import { ownerHour } from '@shared/dates';
import { snapshotAreas } from './cardinal/cardinal-map';
import { codeReviewTick } from './run/code-review';
import { agentTrust } from './cardinal/trust';
import { qualityReport } from './cardinal/quality';
import { zHttpUrl } from '@shared/schemas';
import { toDayKey } from '@shared/dates';
import type { Department } from './contract';

/** when this REVERSE started: an install of a repair counts as done once the app started after it */
const APP_STARTED_AT = Date.now();

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const agentsService = perContext((ctx: AppContext) => new AgentsService(ctx));

/** Reads a vault note for an agent; any problem (no vault, closed zone, missing file) just means "no material". */
const reader = (ctx: AppContext) => (rel: string): string | null => {
  try {
    return vaultService(ctx).read(rel).content;
  } catch {
    return null;
  }
};

export const outboxService = perContext((ctx: AppContext) => new OutboxService(ctx, agentsService(ctx)));
export const inboxService = perContext((ctx: AppContext) => new InboxService(ctx, agentsService(ctx), () => outboxService(ctx).readable().map((b) => ({ ...b, access: outboxService(ctx).imapAccess(b.id) }))));

/** The mailbox a call names: its id, or a region = the region's first mailbox. */
const boxOf = (x: { id?: MailboxId | undefined; region?: 'us' | 'pl' | undefined }): MailboxId => {
  const id = x.id ?? x.region;
  if (!id) throw new DeskError('VALIDATION', 'какой ящик?');
  return id;
};

export const voiceService = perContext((ctx: AppContext) => new VoiceService(ctx, agentsService(ctx), undefined, sharedVoice(ctx.log), undefined, null));

export const agentRunner = perContext((ctx: AppContext) => new AgentRunner(agentsService(ctx), ctx, reader(ctx)));

const keyOf = (slot: number) => `agents.key.${slot}` as SecretKey;


/** One bridge client per app: the bridge lives in <userData>/bridge (installed by `npm run bridge:install`). */
const bridgeOf = perContext((ctx: AppContext) => new BridgeClient(join(ctx.paths.userData, 'bridge')));

export default defineModule({
  id: 'agents',
  migrations,

  init: (ctx) => {
    agentsService(ctx).seed();
    // the trust ladder (trust.ts): each office agent's proposals get the autonomy it earned, under the owner's level
    ctx.actions.setTrust(agentTrust(ctx.db, ctx.clock));
    registerProvider('office', {
      make: (c) => new OfficeProvider(agentRunner(c), () => c.settings.get().assistant.engineSlot),
      problem: () => null,
    });
  },

  ipc: (ctx) => {
    const svc = agentsService(ctx);
    const runner = agentRunner(ctx);
    const engines = () => svc.engineBook.engines((slot) => runner.engines.hasKey(slot));
    return [
      implement(agentsContract, {
        bridgeInfo: () => bridgeOf(ctx).info(),
        bridgeStart: ({ id, mode }) => bridgeOf(ctx).start(id, mode),
        bridgeStop: ({ id }) => bridgeOf(ctx).stop(id),
        bridgeTurn: ({ id, prompt, since }) => readTurn(id, prompt, since),
        feed: ({ agentId, limit }) => svc.feed(limit, agentId),
        trace: ({ taskId }) => svc.trace(taskId),
        overview: () => svc.overview(),
        galaxy: () => svc.galaxy(),
        quality: ({ days }) => qualityReport(ctx.db, ctx.clock.now(), days, selfdevOn(svc), ctx.settings.get().reverse.autonomy),
        selfdevSet: ({ on }) => {
          svc.setMeta('selfdev', on ? '1' : '0');
          return { on };
        },
        detail: ({ id }) => svc.detail(id),
        tasks: ({ status }) => svc.tasks(status),
        taskCreate: ({ agentId, title, brief }) => svc.createTask(agentId, title, brief),
        taskSet: ({ id, status, result }) => svc.setTask(id, status, result),
        taskRemove: ({ id }) => svc.removeTask(id),
        layerGrant: ({ id, layer }) => svc.setGrant(id, layer),
        mailboxes: () => outboxService(ctx).mailboxes(),
        mailboxSave: (input) => outboxService(ctx).saveMailbox(input),
        mailboxClearPassword: (x) => outboxService(ctx).clearPassword(boxOf(x)),
        mailboxVerify: (x) => outboxService(ctx).verify(boxOf(x)),
        mailboxTest: (x) => outboxService(ctx).testSend(boxOf(x), x.to, x.copyOf),
        placementTest: (x) => outboxService(ctx).placementTest(boxOf(x), x.to),
        placementMark: (x) => outboxService(ctx).placementMark(boxOf(x), x.at, x.where),
        mailboxAuto: (x) => outboxService(ctx).setAuto(boxOf(x), x.on),
        mailboxAdd: ({ region }) => outboxService(ctx).addMailbox(region),
        mailboxRemove: ({ id }) => outboxService(ctx).removeMailbox(id),
        outbox: () => outboxService(ctx).items(),
        outboxSend: ({ id }) => outboxService(ctx).send(id, true),
        outboxSkip: ({ id }) => outboxService(ctx).skip(id),
        outboxPhoto: ({ id }) => outboxService(ctx).photo(id),
        outboxDossier: ({ id }) => letterDossier(ctx, id),
        outboxRewrite: ({ id, note }) => outboxService(ctx).rewrite(id, note),
        outboxRelease: ({ id }) => outboxService(ctx).release(id),
        outboxReleaseClean: () => outboxService(ctx).releaseClean(),
        feedbackAdd: ({ agentId, taskId, verdict, note }) => svc.addFeedback(agentId, taskId, verdict, note),
        decisions: ({ limit }) => svc.ownerDesk.decisions(limit),
        agentTune: ({ id, goal, rules, reset }) => svc.tune(id, goal, rules, reset),
        agentPrefer: ({ id, slot }) => svc.setPrefer(id, slot),
        proposals: () => svc.ownerDesk.proposals(),
        routines: () => svc.ownerDesk.routines(),
        routineOff: ({ id }) => {
          svc.ownerDesk.routineOff(id);
          return { ok: true as const };
        },
        proposalAct: ({ id, approve }) => {
          svc.ownerDesk.proposalAct(id, approve);
          return { ok: true as const };
        },
        proposalAnswer: ({ id, choice }) => {
          svc.ownerDesk.answerQuestion(id, choice);
          return { ok: true as const };
        },
        taskNote: ({ id, text }) => ({ ok: true as const, ...svc.steer(id, text) }),
        leash: () => ({ ...svc.engineBook.leash(), parallel: svc.engineBook.parallel() }),
        leashSet: ({ cap, parallel }) => {
          if (cap !== undefined) svc.setMeta('beats_cap', String(cap));
          if (parallel !== undefined) svc.setMeta('parallel', String(parallel));
          return { ...svc.engineBook.leash(), parallel: svc.engineBook.parallel() };
        },
        brief: ({ agentId, taskId }) => svc.brief(agentId, taskId, reader(ctx)),
        engines,
        engineSave: ({ apiKey, ...engine }) => {
          svc.engineBook.saveEngine(engine);
          if (apiKey) ctx.secrets.set(keyOf(engine.slot), apiKey);
          // a key just put in, or an address just changed, is tried at once (its card shows whether the provider answers)
          if (apiKey || runner.engines.hasKey(engine.slot)) void runner.engines.probe(engine.slot).then(() => ctx.events.emit({ type: 'data:changed', namespace: 'agents' }));
          return engines();
        },
        engineRemove: ({ slot }) => {
          svc.engineBook.removeEngine(slot);
          ctx.secrets.clear(keyOf(slot));
          return engines();
        },
        engineModels: ({ slot }) => runner.engines.models(slot),
        run: ({ id }) => runner.run(id),
        pipelines: () => svc.pipelines(),
        pipelineStart: ({ slug, input }) => ({ runId: svc.startPipeline(slug, input) }),
        voiceInfo: ({ who }) => voiceService(ctx).info(who),
        voiceSet: ({ speaker, who }) => {
          voiceService(ctx).setSpeaker(speaker, who);
          return { speaker };
        },
        voiceSpeak: ({ text, who }) => voiceService(ctx).speak(text, who),
        voiceHear: ({ audio, mime }) => voiceService(ctx).hear(audio, mime),
        voiceHearAny: ({ audio, mime }) => voiceService(ctx).hearAny(audio, mime),
        quickCard: ({ text, lang, kind }) => voiceService(ctx).quickCard(text, lang, kind),
        mediaFetch: async ({ url }) => ({ dataUrl: await webImage((u, i) => ctx.http(u, i), url) }),
        presenceOverlay: ({ on }) => {
          ctx.platform.presence?.setOverlay(on);
          return { on: ctx.platform.presence?.overlayOn() ?? false };
        },
        presenceOverlayState: () => ({ on: ctx.platform.presence?.overlayOn() ?? false }),
        presenceMouse: ({ through }) => {
          ctx.platform.presence?.overlayMouse(through);
          return null;
        },
        browserOpen: ({ url }) => ctx.platform.browser?.open(url) ?? { open: false, url: '', title: '', loading: false, canBack: false, canForward: false },
        browserBounds: ({ rect }) => {
          ctx.platform.browser?.bounds(rect);
          return null;
        },
        browserNav: ({ action }) => ctx.platform.browser?.nav(action) ?? { open: false, url: '', title: '', loading: false, canBack: false, canForward: false },
        browserState: () => ctx.platform.browser?.state() ?? { open: false, url: '', title: '', loading: false, canBack: false, canForward: false },
        presenceRelay: ({ msg }) => {
          ctx.platform.presence?.relay(msg);
          return null;
        },
        presenceLook: async () => {
          const look = ctx.platform.presence?.look;
          if (!look) throw new Error('снимок экрана доступен только в запущенной программе');
          return look();
        },
        presenceFrame: ({ dataUrl }) => {
          if (!ctx.settings.section('app').camera) throw new Error('камера выключена в настройках');
          const frame = ctx.platform.presence?.frame;
          if (!frame) throw new Error('камера доступна только в запущенной программе');
          return frame(dataUrl);
        },
        presenceShowMain: () => {
          ctx.platform.presence?.showMain();
          return null;
        },
        away: () => svc.officeDay.away(ctx.health.broken()),
        twitch: () => twitchStatus(),
        awaySeen: () => {
          svc.officeDay.markSeen();
          return null;
        },
        paused: () => ({ paused: svc.paused() }),
        pauseSet: ({ paused }) => {
          svc.setPaused(paused);
          return { paused };
        },
        autorun: () => ({ on: svc.meta('autorun') === '1' }),
        autorunSet: ({ on }) => {
          svc.setMeta('autorun', on ? '1' : '0');
          return { on };
        },
      }),
    ];
  },

  actionKinds: (ctx) => {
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
  },

  tools: (ctx) => [
    defineTool({
      name: 'office_status',
      recordType: 'office',
      description: 'State of the agent office right now: tasks by status, what runs, what waits for the human, engines and today\'s budget, pause.',
      args: z.object({}),
      run: (_args, t) => {
        const counts = t.db.all<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM agent_tasks GROUP BY status');
        const live = t.db.all<{ id: number; agent: string; title: string; status: string }>(
          "SELECT t.id, a.name AS agent, t.title, t.status FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.status IN ('running', 'waiting') ORDER BY t.status DESC, t.updated_at DESC LIMIT 12",
        );
        const engines = t.db.all<{ name: string; model: string; enabled: number; day_req: number; req_cap: number; day_tokens: number; token_cap: number; cooldown_until: string | null }>(
          'SELECT name, model, enabled, day_req, req_cap, day_tokens, token_cap, cooldown_until FROM agent_engines ORDER BY priority',
        );
        // a rest that has ended is history («resting_until 03.12» made working engines look asleep)
        const paused = t.db.get<{ value: string }>("SELECT value FROM agent_meta WHERE key = 'paused'")?.value === '1';
        return {
          paused,
          tasks: Object.fromEntries(counts.map((c) => [c.status, c.n])),
          running_or_waiting: live,
          engines: engines.map((e) => ({ name: e.name, model: e.model, enabled: e.enabled === 1, today: `${e.day_req}${e.req_cap ? `/${e.req_cap}` : ''} запросов, ${e.day_tokens}${e.token_cap ? `/${e.token_cap}` : ''} токенов`, resting_until: e.cooldown_until && Date.parse(e.cooldown_until) > t.now.getTime() ? e.cooldown_until : null })),
        };
      },
    }),
    defineTool({
      name: 'office_feed',
      recordType: 'office',
      description: 'Latest events of the agent office (who did what, hand-offs, errors), newest first.',
      args: z.object({ limit: z.number().int().min(1).max(30).default(12), agent: z.string().max(40).optional() }),
      run: (args, t) =>
        t.db
          .all<{ at: string; agent: string; kind: string; text: string; peer: string | null }>(
            `SELECT e.created_at AS at, a.name AS agent, e.kind, e.text, p.name AS peer FROM agent_events e JOIN agents a ON a.id = e.agent_id LEFT JOIN agents p ON p.id = e.peer_id ${args.agent ? 'WHERE a.slug = ?' : ''} ORDER BY e.id DESC LIMIT ${args.limit}`,
            args.agent ? [args.agent] : [],
          )
          .map((e) => ({ at: e.at, agent: e.agent, kind: e.kind, to: e.peer, text: truncate(e.text, 160) })),
    }),
    defineTool({
      name: 'office_result',
      recordType: 'office',
      description: 'The result text of one office task by id (truncated), with its status and who made it.',
      args: z.object({ task_id: z.number().int().positive() }),
      run: (args, t) => {
        const r = t.db.get<{ id: number; title: string; status: string; agent: string; result: string }>(
          'SELECT t.id, t.title, t.status, a.name AS agent, t.result FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.id = ?',
          [args.task_id],
        );
        return r ? { id: r.id, title: r.title, status: r.status, agent: r.agent, result: truncate(r.result, 2500) } : { found: false, id: args.task_id };
      },
    }),
    defineTool({
      name: 'archive_items',
      recordType: 'office',
      description:
        "S3X://SYSTEM's archive, what the system learned, by layer: сырьё (raw, not confirmed yet, burns in 14 days), проверено (confirmed, of little use now), знание (confirmed and useful, waits for a quest), правило (the owner said «да»), отсеяно (dropped by the sieve: advert, duplicate, foreign text). Newest first, with the count of every layer. Add a find with propose_action archive.add.",
      args: z.object({ layer: z.enum(LAYERS).optional(), q: z.string().trim().max(80).optional(), limit: z.number().int().min(1).max(50).default(20) }),
      run: (args, t) => {
        type Row = { id: number; layer: string; title: string; summary: string; benefit: string; url: string; source_date: string; score: number | null; verdict: string; found_by: string; checked_by: string; proposal_id: number | null; settled: string; settled_note: string; created_at: string };
        const where: string[] = [];
        const params: unknown[] = [];
        if (args.layer) {
          where.push('layer = ?');
          params.push(args.layer);
        }
        if (args.q) {
          where.push('(title LIKE ? OR summary LIKE ? OR benefit LIKE ? OR url LIKE ?)');
          params.push(`%${args.q}%`, `%${args.q}%`, `%${args.q}%`, `%${args.q}%`);
        }
        params.push(args.limit);
        const title = (layer: string): string => LAYER_TITLE[layer as Layer] ?? layer;
        const rows = t.db.all<Row>(
          `SELECT id, layer, title, summary, benefit, url, source_date, score, verdict, found_by, checked_by, proposal_id, settled, settled_note, created_at FROM archive_items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
          params,
        );
        return {
          counts: Object.fromEntries(t.db.all<{ layer: string; n: number }>('SELECT layer, COUNT(*) AS n FROM archive_items GROUP BY layer').map((r) => [title(r.layer), r.n])),
          items: rows.map((r) => ({ id: r.id, layer: title(r.layer), title: r.title, what: truncate(r.summary, 300), benefit: r.benefit, url: r.url, date: r.source_date, score: r.score, verdict: r.verdict, answer: r.settled === 'taken' ? `в деле: ${r.settled_note}` : r.settled === 'dropped' ? `не нужно: ${r.settled_note}` : '', found_by: r.found_by, checked_by: r.checked_by, quest: r.proposal_id, at: r.created_at })),
        };
      },
    }),
    defineTool({
      name: 'repairs',
      recordType: 'office',
      description:
        "The Repairer's journal (mechanic «Ремонтник»): troubles of the pain ladder that code can fix go to the Eye without a window; it fixes them in a worktree, the checks and a second look judge, a passed one is installed at night. Per repair: the trouble, status, cause, what changed, files, checks, the second look's verdict, the commit and the terminal's own verdict. Read it at the start of a terminal session: every repair without eye_verdict waits for the Eye or Llivel (git show <commit>), then `node scripts/repair-review.mjs <id> ok|bad --by Глаз|Лливель --note … [--lesson …]`; «bad» reverts an installed repair and teaches the next ones.",
      args: z.object({ unjudged: z.boolean().default(false), limit: z.number().int().min(1).max(50).default(15) }),
      run: (args, t) => {
        const rows = t.db.all<{ id: number; job: string; label: string; error: string; status: string; commit_sha: string | null; cause: string; summary: string; files: string; checks: string; review_verdict: string | null; review_note: string; eye_verdict: string | null; eye_by: string | null; eye_note: string; created_at: string; installed_at: string | null }>(
          `SELECT * FROM repairs ${args.unjudged ? "WHERE eye_verdict IS NULL AND status IN ('ready','installing','installed','rejected','failed','nofix')" : ''} ORDER BY id DESC LIMIT ?`,
          [args.limit],
        );
        const lessons = t.db.all<{ lesson: string; by: string; at: string }>('SELECT lesson, by, at FROM repair_lessons ORDER BY id DESC LIMIT 10');
        return {
          repairs: rows.map((r) => ({ id: r.id, trouble: r.label, job: r.job, error: r.error, status: REPAIR_WORD[r.status as RepairStatus] ?? r.status, commit: r.commit_sha?.slice(0, 7) ?? null, cause: r.cause, change: r.summary, files: r.files.split('\n').filter(Boolean), checks: r.checks, second_look: r.review_verdict ? `${r.review_verdict}: ${r.review_note}` : r.review_note || null, terminal: r.eye_verdict ? `${r.eye_verdict} (${r.eye_by}): ${r.eye_note}` : 'ждёт проверки', at: r.created_at, installed_at: r.installed_at })),
          lessons,
        };
      },
    }),
    defineTool({
      name: 'code_reviews',
      recordType: 'office',
      description:
        "The journal of code reviews (plan 04 §3.1): every new commit on main of REVERSE gets the Eye's second look by itself. Per commit: who wrote it, the verdict (ок / замечания / неясно / ждёт / только заметки / до журнала), the findings (file, line, «bug» = surely broken or «risk» = breaks in a named case, the problem) and the office task. Newest first; status «issues» lists only commits with findings. Off by default (Настройки → REVERSE): then every commit is «до журнала». When on, read it at the start of a terminal session and fix or answer what the reviewer found.",
      args: z.object({ status: z.enum(['issues', 'ok', 'unclear', 'new', 'skipped', 'baseline']).optional(), limit: z.number().int().min(1).max(50).default(15) }),
      run: (args, t) => {
        const title: Record<string, string> = { ok: 'ок', issues: 'замечания', unclear: 'неясно', new: 'ждёт', skipped: 'только заметки', baseline: 'до журнала' };
        const rows = t.db.all<{ sha: string; subject: string; author: string; committed_at: string; status: string; findings: string; summary: string; reviewer: string; task_id: number | null; reviewed_at: string | null }>(
          `SELECT sha, subject, author, committed_at, status, findings, summary, reviewer, task_id, reviewed_at FROM code_reviews ${args.status ? 'WHERE status = ?' : "WHERE status <> 'baseline'"} ORDER BY committed_at DESC LIMIT ?`,
          args.status ? [args.status, args.limit] : [args.limit],
        );
        const counts = Object.fromEntries(t.db.all<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM code_reviews GROUP BY status').map((r) => [title[r.status] ?? r.status, r.n]));
        return {
          counts,
          commits: rows.map((r) => {
            let findings: unknown = [];
            try {
              findings = JSON.parse(r.findings);
            } catch {
              findings = r.findings;
            }
            return { sha: r.sha.slice(0, 7), subject: r.subject, author: r.author, at: r.committed_at, verdict: title[r.status] ?? r.status, summary: r.summary, findings, reviewer: r.reviewer, task: r.task_id, reviewed_at: r.reviewed_at };
          }),
        };
      },
    }),
    defineTool({
      name: 'archive_quests',
      recordType: 'office',
      description:
        "The quests and lessons S3X://SYSTEM's headquarters put on the Altar from its archive: a quest for the office (on «да» it becomes a goal), a quest for the terminal (code of REVERSE: work for Llivel or the Eye), a lesson for an agent; the owner's decision (ждёт / да / нет, or closed by itself when its goal — a job working again or a deficit at its set point — held a day, or by a terminal that found it already done), the plan, the knowledge it stands on, the office task it became, and whether a terminal quest is done. A terminal quest with «да» and not done waits for Llivel or the Eye; when it is done: propose_action archive.quest_done. A waiting quest a terminal finds already done is closed the same way, with from llivel/eye and what shows it.",
      args: z.object({ status: z.enum(['waiting', 'approved', 'dismissed', 'all']).default('all'), limit: z.number().int().min(1).max(30).default(15) }),
      run: (args, t) => {
        const map = { waiting: 'proposed', approved: 'approved', dismissed: 'dismissed' } as const;
        const rows = t.db.all<{ id: number; who: string; title: string; brief: string; why: string; status: string; agent: string; task_id: number | null; cards: string; done_at: string | null; note: string; created_at: string; closed_by: string; goal: string }>(
          `SELECT p.id, q.who, p.title, p.brief, p.why, p.status, a.name AS agent, q.task_id, q.cards, q.done_at, q.note, q.created_at, q.closed_by, q.goal FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id JOIN agents a ON a.id = p.agent_id ${args.status === 'all' ? '' : 'WHERE p.status = ?'} ORDER BY q.proposal_id DESC LIMIT ?`,
          args.status === 'all' ? [args.limit] : [map[args.status], args.limit],
        );
        return rows.map((r) => {
          let ids: number[] = [];
          try {
            ids = (JSON.parse(r.cards) as unknown[]).filter((x): x is number => Number.isInteger(x));
          } catch {
            ids = [];
          }
          const cards = ids.length ? t.db.all<{ id: number; title: string; url: string; layer: string }>(`SELECT id, title, url, layer FROM archive_items WHERE id IN (${ids.map(() => '?').join(', ')})`, ids) : [];
          return {
            id: r.id,
            kind: r.who === 'lesson' ? `урок агенту «${r.agent}»` : r.who === 'office' ? 'квест для Офиса' : 'квест для терминала',
            title: r.title,
            decision: r.closed_by === 'goal' ? 'закрыт сам: цель достигнута' : r.closed_by === 'terminal' ? 'закрыт терминалом: уже сделано' : r.closed_by === 'merged' ? 'снят сам: заменён новым с той же целью' : r.status === 'proposed' ? 'ждёт' : r.status === 'approved' ? 'да' : 'нет',
            goal: r.goal,
            plan: truncate(r.brief, 800),
            why: r.why,
            cards: cards.map((c) => ({ id: c.id, title: c.title, url: c.url, layer: LAYER_TITLE[c.layer as Layer] ?? c.layer })),
            task_id: r.task_id,
            done: r.done_at ? { at: r.done_at, note: r.note } : null,
            at: r.created_at,
          };
        });
      },
    }),
    defineTool({
      name: 'office_agents',
      recordType: 'office',
      description:
        "The office team, for plans: each agent's slug, name, department, what it does, what it may use (web, code, checks, heavy = big models first), whether it prepares things for outside (then it may only be the last stage of a plan), whether plans may include it, and its own engine if one is set. Use the slugs in agent.task and agent.plan.",
      args: z.object({}),
      run: (_args, t) => {
        const engines = new Map(t.db.all<{ slot: number; name: string }>('SELECT slot, name FROM agent_engines').map((e) => [e.slot, e.name]));
        return t.db.all<{ slug: string; name: string; department: string; role: string; outbound: number; prefer_slot: number }>('SELECT slug, name, department, role, outbound, prefer_slot FROM agents ORDER BY sort, id').map((a) => {
          const stock = ROSTER.find((r) => r.slug === a.slug);
          return {
            id: a.slug,
            name: a.name,
            department: DEPARTMENT_INFO[a.department as Department]?.title ?? a.department,
            does: truncate(stock?.plain ?? a.role, 160),
            can: [stock?.web ? 'web' : '', stock?.code ? 'code' : '', stock?.checks ? 'checks' : '', stock?.heavy ? 'heavy' : ''].filter(Boolean),
            outbound: a.outbound === 1,
            plannable: !NOT_PLANNED.has(a.slug),
            engine: a.prefer_slot ? (engines.get(a.prefer_slot) ?? null) : null,
          };
        });
      },
    }),
    defineTool({
      name: 'office_job',
      recordType: 'office',
      description:
        "One job of S3X://SYSTEM by the id of its goal task (agent.task without an agent and agent.plan return it): the plan's stages in order with agent, status, kind of work, the engine and model that answered and an excerpt of each result, then the summary once the conveyor is done. For an ordinary task id: that task with its kind and engine.",
      args: z.object({ task_id: z.number().int().positive() }),
      run: (args, t) => {
        type Row = { id: number; title: string; status: string; result: string; origin: string; kind: string; engine: string | null; model: string; agent: string; stage: number };
        const cols = 't.id, t.title, t.status, t.result, t.origin, t.kind, e.name AS engine, t.engine_model AS model, a.name AS agent, t.stage';
        const from = 'FROM agent_tasks t JOIN agents a ON a.id = t.agent_id LEFT JOIN agent_engines e ON e.slot = t.engine_slot';
        const engineOf = (r: Row): string | null => (r.engine ? `${r.engine}${r.model ? ` (${r.model})` : ''}` : null);
        const goal = t.db.get<Row>(`SELECT ${cols} ${from} WHERE t.id = ?`, [args.task_id]);
        if (!goal) return { found: false, id: args.task_id };
        const pipe = t.db.get<{ id: number; steps: string }>('SELECT id, steps FROM agent_pipelines WHERE slug = ?', [`goal-${goal.id}`]);
        if (!pipe) {
          const planning = /^цель[:\s]/i.test(goal.title) && (goal.status === 'queued' || goal.status === 'running');
          return { id: goal.id, title: goal.title, agent: goal.agent, status: goal.status, ...(planning ? { note: 'штаб ещё составляет план' } : {}), kind: goal.kind, engine: engineOf(goal), origin: goal.origin || 'reverse', result: truncate(goal.result, 2500) };
        }
        const run = t.db.get<{ id: number; status: string }>('SELECT id, status FROM agent_runs WHERE pipeline_id = ? ORDER BY id DESC LIMIT 1', [pipe.id]);
        const steps = JSON.parse(pipe.steps) as { agent: string; title: string }[];
        const tasks = run ? t.db.all<Row>(`SELECT ${cols} ${from} WHERE t.run_id = ? ORDER BY t.stage`, [run.id]) : [];
        const last = tasks.find((x) => x.stage === steps.length - 1);
        return {
          id: goal.id,
          title: goal.title,
          origin: goal.origin || 'reverse',
          plan: truncate(goal.result, 1200),
          conveyor: run ? { id: run.id, status: run.status } : null,
          stages: steps.map((st, i) => {
            const x = tasks.find((y) => y.stage === i);
            return { stage: i + 1, agent: x?.agent ?? st.agent, title: st.title, status: x?.status ?? 'pending', task_id: x?.id ?? null, kind: x?.kind ?? '', engine: x ? engineOf(x) : null, excerpt: x?.result ? truncate(x.result, 300) : '' };
          }),
          summary: last && (last.status === 'done' || last.status === 'waiting') ? truncate(last.result, 2500) : null,
        };
      },
    }),
    defineTool({
      name: 'office_jobs',
      recordType: 'office',
      description: "S3X://SYSTEM's latest goals, from REVERSE and from the terminals, newest first: the goal task id (for office_job), its title, where it came from and how far its conveyor got.",
      args: z.object({ limit: z.number().int().min(1).max(30).default(10) }),
      run: (args, t) =>
        t.db
          .all<{ id: number; title: string; status: string; origin: string; created_at: string }>(
            "SELECT t.id, t.title, t.status, t.origin, t.created_at FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE a.slug = 'llivel' AND t.title LIKE 'Цель:%' ORDER BY t.id DESC LIMIT ?",
            [args.limit],
          )
          .map((g) => {
            const run = t.db.get<{ id: number; status: string; steps: string }>('SELECT r.id, r.status, p.steps FROM agent_pipelines p JOIN agent_runs r ON r.pipeline_id = p.id WHERE p.slug = ? ORDER BY r.id DESC LIMIT 1', [`goal-${g.id}`]);
            const done = run ? (t.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM agent_tasks WHERE run_id = ? AND status IN ('done', 'waiting')", [run.id])?.n ?? 0) : 0;
            const total = run ? (JSON.parse(run.steps) as unknown[]).length : 0;
            return { id: g.id, title: g.title, origin: g.origin || 'reverse', at: g.created_at, conveyor: run ? `${run.status}: ${done}/${total}` : g.status === 'done' ? 'без конвейера' : 'план составляется' };
          }),
    }),
    defineTool({
      name: 'office_quality',
      recordType: 'office',
      description:
        "S3X://SYSTEM's quality ledger: for each kind of work (план, код, текст, поиск, сортировка, общее), engine and model, the tasks it answered in the last days — useful, empty, failed — the owner's good/bad marks and letters sent or skipped from them, with a score. The dispatcher reads it to put engines that keep failing a kind last.",
      args: z.object({ days: z.number().int().min(1).max(60).default(14), kind: z.enum(WORK_KINDS).optional() }),
      run: (args, t) => {
        const names = new Map(t.db.all<{ slot: number; name: string }>('SELECT slot, name FROM agent_engines').map((e) => [e.slot, e.name]));
        const rows = ledger((sql, params) => t.db.all(sql, params), new Date(t.now.getTime() - args.days * 86_400_000).toISOString()).filter((r) => !args.kind || r.kind === args.kind);
        return {
          days: args.days,
          rows: rows.map((r) => ({ id: `${r.kind}:${r.slot}:${r.model}`, kind: KIND_TITLE[r.kind], engine: names.get(r.slot) ?? `#${r.slot}`, model: r.model, runs: r.runs, useful: r.useful, empty: r.empty, failed: r.failed, good: r.good, bad: r.bad, letters_sent: r.sent, letters_skipped: r.skipped, score: Math.round(r.score * 100) / 100 })),
        };
      },
    }),
    defineTool({
      name: 'away_report',
      recordType: 'task',
      description:
        "What happened in REVERSE since the owner last looked: the office's tasks, the friend's call marks, leads that replied, letters sent and held, offers that moved, portfolio visits, orders worth a look, new leads, the Altar, broken background jobs. Plain text; every number is a count of real rows.",
      args: z.object({}),
      run: () => ({ report: agentsService(ctx).officeDay.away(ctx.health.broken())?.text ?? 'Нового нет.' }),
    }),
    defineTool({
      name: 'reverse_health',
      recordType: 'task',
      description: 'The pulse of REVERSE right now: background jobs that are broken (label, error, hint, failing since), the scheduled background jobs (every N min, running now, last pass ms, passes skipped while one was still going) and whether «Тишина» (everything the app does by itself held) is on.',
      args: z.object({}),
      run: () => ({
        silence: isSilent(ctx),
        broken: ctx.health.broken().map((b) => ({ label: b.label, error: b.lastError, hint: b.hint, since: b.failingSince })),
        // what the app does by itself: how often, whether it is running now, how long the last pass took (core/jobs.ts)
        jobs: backgroundJobs.list(),
      }),
    }),
  ],

  start: (ctx) => {
    ctx.log.info('agents: office ready');
    // the local speech recogniser is a child process: only the running app has one
    voiceService(ctx).listenWith(sharedListener(ctx.log));
    voiceService(ctx).warm();
    // the quality ledger learns once who answered in the two weeks before it existed: the dispatcher does not start blind
    try {
      agentsService(ctx).engineBook.ledger(1);
    } catch (error) {
      ctx.log.warn('agents: quality ledger backfill failed', error);
    }
    // a find in the archive is its address and title (archive.ts): the rows from before get the new key once
    try {
      const svc = agentsService(ctx);
      if (svc.meta('archive_fp') !== '2') {
        const n = archiveOf(ctx).refingerprint();
        svc.setMeta('archive_fp', '2');
        if (n) ctx.log.info(`agents: archive gave ${n} finds the new key`);
      }
    } catch (error) {
      ctx.log.warn('agents: archive refingerprint failed', error);
    }
    // engines with a key that never answered yet check themselves a little after the start
    const t = setTimeout(() => {
      const runner = agentRunner(ctx);
      const fresh = agentsService(ctx)
        .engineBook.engineRows()
        .filter((e) => e.enabled === 1 && e.ok_count === 0 && (e.fail_count === 0 || e.last_error.startsWith('проверка:') || e.base_url.includes('ID_АККАУНТА')) && runner.engines.hasKey(e.slot));
      void (async () => {
        for (const e of fresh) await runner.engines.probe(e.slot).catch(() => undefined);
      })();
    }, 20_000);
    t.unref?.();
  },

  stop: () => stopSharedVoice(),

  tick: (ctx, now) => {
    const svc = agentsService(ctx);
    const silent = isSilent(ctx);
    try {
      presenceTick(ctx, svc, now);
    } catch (error) {
      ctx.log.warn('agents: away watch failed', error);
    }
    // the archive of S3X://SYSTEM lets expired finds go, once a day (archive.ts: raw and dropped 14 days, checked 90)
    if (!silent && lastArchiveBurn.get(ctx) !== toDayKey(now)) {
      lastArchiveBurn.set(ctx, toDayKey(now));
      try {
        const gone = archiveOf(ctx).burn();
        if (gone) ctx.log.info(`agents: archive let ${gone} expired finds go`);
      } catch (error) {
        ctx.log.warn('agents: archive burn failed', error);
      }
    }
    // the stall guard reads the office's own record every 15 minutes (cheap: one query)
    if (now.getTime() - (lastStallCheck.get(ctx) ?? 0) >= 15 * 60_000) {
      lastStallCheck.set(ctx, now.getTime());
      try {
        stallCheck(ctx, now);
        if (!silent && sendsOutside(ctx.team)) outboxService(ctx).watchWriters();
        painPass(ctx, silent);
        // a quest whose goal is reached and held a day closes itself (cardinal/quest-goals.ts)
        questGoalPass(ctx, now);
        // a cheap office quest that waited a day is taken by the office itself (cardinal/quest-autostart.ts)
        questAutostartPass(ctx, now);
        // a goal whose conveyor broke or hung goes on (cardinal/goal-runs.ts)
        goalRunsPass(ctx, svc, now);
        // what the archive knows, as one note in the owner's vault, once a day (cardinal/vault-copy.ts)
        if (!silent) vaultCopyPass(ctx, now);
        // at night the agents' memory is sorted (cardinal/memory-sleep.ts)
        memorySleep(ctx, now);
        // the Repairer (cardinal/repair.ts): one repair at a time runs on in the background, the pass never waits for it
        void repairPass(ctx, silent, APP_STARTED_AT).catch((error: unknown) => ctx.log.warn('agents: repair pass failed', error));
        void nightPrep(ctx, now, silent).catch((error: unknown) => ctx.log.warn('agents: night prep failed', error));
        void pictureAskPass(ctx, now, silent).catch((error: unknown) => ctx.log.warn('agents: letters with a picture failed', error));
      } catch (error) {
        ctx.log.warn('agents: stall check failed', error);
      }
    }
    // the Eye's look at new commits of REVERSE (code-review.ts): git is read every 15 minutes, one review task at a time
    if (!silent && now.getTime() - (lastCodeReview.get(ctx) ?? 0) >= 15 * 60_000) {
      lastCodeReview.set(ctx, now.getTime());
      void codeReviewTick(ctx, svc).catch((error: unknown) => ctx.log.warn('agents: code review step failed', error));
    }
    // in the shared team only the main computer makes the daily tasks, sends mail and reads the replies:
    // two computers doing it would write every letter twice
    if (sendsOutside(ctx.team)) {
      // «Тишина»: no new routine tasks and no letter leaves; replies are still read
      if (!silent) svc.officeDay.dailyRoutines();
      if (!silent) {
        try {
          scoutRhythm(ctx, svc, now);
          mapSnapshot(ctx, now);
        } catch (error) {
          ctx.log.warn('agents: the scout rhythm failed', error);
        }
      }
      if (!silent) void outboxService(ctx)
        .tick()
        .then(() => ctx.health.ok('autosend', 'автоотправка писем (очередь)'))
        .catch((error: unknown) => {
          ctx.log.warn('agents: autosend failed', error);
          ctx.health.fail('autosend', 'автоотправка писем (очередь)', { error: String(error instanceof Error ? error.message : error).slice(0, 160), hint: 'письма стоят в очереди; подробности в desk.log', after: 3 });
        });
      void inboxService(ctx)
        .tick()
        .catch((error: unknown) => {
          ctx.log.warn('agents: reading replies failed', error);
          ctx.health.fail('inbox', 'чтение входящих', { error: String(error instanceof Error ? error.message : error).slice(0, 160), hint: 'ответы лидов могут не дойти; подробности в desk.log', after: 3 });
        });
    }
    if (svc.meta('autorun') !== '1' || silent) return;
    // up to a few tasks in a row: a conveyor then runs through at once instead of one stage per minute
    void (async () => {
      const runner = agentRunner(ctx);
      for (let i = 0; i < 6; i += 1) if ((await runner.runWave()) === 0) break;
    })().catch((error: unknown) => {
      ctx.log.warn('agents: autorun failed', error);
      ctx.health.fail('agents.autorun', 'автозапуск задач агентов', { error: String(error instanceof Error ? error.message : error).slice(0, 160), hint: 'подробности в desk.log; сообщи Глазу', after: 3 });
    });
  },
});

/** How often the scout looks into the Cardinal's map, and in which hours of the owner's day. */
export const SCOUT_EVERY_HOURS = 3;
const SCOUT_HOURS: [number, number] = [8, 23];

/**
 * The scout by the Cardinal's map (cardinal-map.ts): every few hours of the owner's day, one task on the part of REVERSE
 * that lags most, while no scout task waits or works. «стоп саморазвитию» and the office's autorun hold it.
 */
export function scoutRhythm(ctx: AppContext, svc: ReturnType<typeof agentsService>, now: Date): number | null {
  if (svc.meta('autorun') !== '1' || !selfdevOn(svc)) return null;
  const h = ownerHour(now);
  if (h < SCOUT_HOURS[0] || h >= SCOUT_HOURS[1]) return null;
  const scout = ctx.db.prepare('SELECT id FROM agents WHERE slug = ?').get(SCOUT_SLUG) as { id: number } | undefined;
  if (!scout) return null;
  if (ctx.db.prepare("SELECT 1 FROM agent_tasks WHERE agent_id = ? AND status IN ('queued', 'running')").get(scout.id)) return null;
  const last = ctx.db.prepare('SELECT MAX(created_at) AS at FROM agent_tasks WHERE agent_id = ?').get(scout.id) as { at: string | null };
  if (last.at && now.getTime() - Date.parse(last.at) < SCOUT_EVERY_HOURS * 3_600_000) return null;
  const pick = scoutPick(ctx);
  return svc.createTask(scout.id, `${CARDINAL_SCOUT_TITLE}${pick.area.name}`, `Карта Кардинала: область «${pick.area.name}» (${pick.state.value}); направление: ${pick.direction}. Находки со ссылкой — в архив, их проверит сито.`, { kind: 'research', duty: true }).id;
}

/** The map's numbers are written once an hour (the latest of the day stays): the progress the map in «Среда» draws. */
const lastMapSnapshot = new WeakMap<AppContext, number>();
export function mapSnapshot(ctx: AppContext, now: Date): void {
  const last = lastMapSnapshot.get(ctx) ?? 0;
  if (now.getTime() - last < 3_600_000) return;
  lastMapSnapshot.set(ctx, now.getTime());
  snapshotAreas(ctx.db, now);
  // a part that held its bar for a week gets the next step of it (cardinal/rising-bar.ts)
  risingBarPass(ctx, now);
  // the tree: what dried up, what waited too long, and its count for the day (cardinal/tree-growth.ts)
  treePass(ctx, now);
  walWatch(ctx);
}

const lastStallCheck = new WeakMap<AppContext, number>();
const lastArchiveBurn = new WeakMap<AppContext, string>();
const lastCodeReview = new WeakMap<AppContext, number>();

/**
 * The stall guard across runs (stall.ts): a recurring job of the office whose last three runs did nothing becomes a broken
 * job in the pulse of background jobs (a toast, then every 12 hours), and says «снова работает» when it produces again.
 */
export function stallCheck(ctx: AppContext, now: Date): { stalls: number } {
  const since = new Date(now.getTime() - 14 * 86_400_000).toISOString();
  const runs = ctx.db
    .prepare(
      `SELECT t.id, a.slug AS agent, a.name AS agentName, t.title, t.status, substr(t.result, 1, 2000) AS result, t.updated_at AS updatedAt
       FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.updated_at >= ? AND t.status IN ('done', 'failed', 'waiting')`,
    )
    .all(since) as SeriesRun[];
  const { stalls, fine, live } = judgeSeries(runs, now);
  const svc = agentsService(ctx);
  for (const s of stalls) {
    // a writer whose mailbox cannot send from this computer is held by the balance on purpose: it is not run, so
    // its last runs never change and the old «stall» stood on the board for days (a mailbox whose password lives on another computer)
    const box = mailboxOfWriter(s.agent);
    if (box && !svc.officeDay.mailboxReady(box)) {
      if (ctx.health.broken().some((b) => b.job === s.job)) ctx.health.retire(s.job, 'автор стоит по балансу: его ящик не отправляет с этого компьютера');
      continue;
    }
    ctx.health.fail(s.job, `застой: ${s.label}`, {
      error: `${s.runs} раза подряд без толку: «${s.excerpt}»`,
      hint: 'открой задачу в Офисе: причина в её итоге; работа сама скажет «снова работает», когда даст результат',
    });
  }
  for (const job of fine) if (ctx.health.broken().some((b) => b.job === job)) ctx.health.ok(job, 'застой рутины');
  // a stall whose work is no longer run (nothing in three days, or its runs deleted) is history: it leaves the board
  const current = new Set([...live, ...stalls.map((s) => s.job)]);
  for (const b of ctx.health.broken()) if (b.job.startsWith('agents.stall.') && !current.has(b.job)) ctx.health.retire(b.job, 'этой работы больше нет: за три дня ни одного запуска');
  // an engine switched off is not broken any more: its old «ключ не принят» leaves the pulse (an engine that answered 402 for ten days)
  const off = new Set((ctx.db.prepare('SELECT slot FROM agent_engines WHERE enabled = 0').all() as { slot: number }[]).map((r) => `engine.${r.slot}`));
  for (const b of ctx.health.broken()) if (off.has(b.job)) ctx.health.retire(b.job, 'движок выключен');
  return { stalls: stalls.length };
}

/** away = no keyboard or mouse anywhere for 30 minutes; a report is worth it after two hours */
const IDLE_MARK_S = 30 * 60;
const AWAY_MS = 2 * 3_600_000;

/**
 * Notices that the owner was away and came back: the system idle time says when he left, a long gap between ticks
 * says the app or the computer was off. On his return after two hours or more the report starts at the moment he left
 * (until now it started at his last «понятно», which was), and one toast says the gist wherever he is in the app.
 */
export function presenceTick(ctx: AppContext, svc: AgentsService, now: Date): void {
  const t = now.getTime();
  const lastTick = Date.parse(svc.meta('away_tick') ?? '');
  if (!Number.isFinite(lastTick) || t - lastTick >= 5 * 60_000) svc.setMeta('away_tick', now.toISOString());
  // the app (or the computer) was off for a long time: that was an absence too
  if (Number.isFinite(lastTick) && t - lastTick >= AWAY_MS && !svc.meta('away_began')) svc.setMeta('away_began', new Date(lastTick).toISOString());
  const idle = ctx.platform.idleSeconds?.();
  const began = svc.meta('away_began') ?? '';
  if (idle !== undefined && idle >= IDLE_MARK_S) {
    if (!began) svc.setMeta('away_began', new Date(t - idle * 1000).toISOString());
    return;
  }
  if (!began || (idle !== undefined && idle > 60)) return;
  svc.setMeta('away_began', '');
  if (t - Date.parse(began) < AWAY_MS) return;
  svc.setMeta('last_seen', began);
  const report = svc.officeDay.away(ctx.health.broken());
  // a toast only for news: what already waited before he left (held letters, the Altar, a broken job) is on the card, not a signal
  if (!report || report.done + report.failed + report.sections.reduce((n, x) => n + x.fresh, 0) === 0) return;
  const gist = report.text.split('\n').slice(1, 5).map((l) => l.replace(/^[·\s–-]+/, '')).join(' · ');
  ctx.notifier.show({ title: 'Пока тебя не было', body: gist.slice(0, 240), kind: 'system', target: { screen: 'agents' } });
}

