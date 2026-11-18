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
import { vaultService } from '../notes/main';
import { agentsContract } from './contract';
import { BridgeClient, readTurn } from './bridge';
import { webImage } from './web-research';
import { join } from 'node:path';
import { registerProvider } from '@main/system/factory';
import { OfficeProvider } from './office-provider';
import { AgentRunner } from './runner';
import { AgentsService } from './service';
import { sharedListener, sharedVoice, stopSharedVoice, VoiceService } from './voice';
import { InboxService } from './inbox';
import { OutboxService, type MailboxId } from './outbox';
import { DeskError } from '@shared/ipc';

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

export const voiceService = perContext((ctx: AppContext) => new VoiceService(ctx, agentsService(ctx), undefined, sharedVoice(ctx.log), undefined, process.env['VITEST'] ? null : sharedListener(ctx.log)));

export const agentRunner = perContext((ctx: AppContext) => new AgentRunner(agentsService(ctx), ctx, reader(ctx)));

const keyOf = (slot: number) => `agents.key.${slot}` as SecretKey;


/** One bridge client per app: the bridge lives in <userData>/bridge (installed by `npm run bridge:install`). */
const bridgeOf = perContext((ctx: AppContext) => new BridgeClient(join(ctx.paths.userData, 'bridge')));

export default defineModule({
  id: 'agents',
  migrations,

  init: (ctx) => {
    agentsService(ctx).seed();
    registerProvider('office', {
      make: (c) => new OfficeProvider(agentRunner(c), () => c.settings.get().assistant.engineSlot),
      problem: () => null,
    });
  },

  ipc: (ctx) => {
    const svc = agentsService(ctx);
    const runner = agentRunner(ctx);
    const engines = () => svc.engines((slot) => runner.hasKey(slot));
    return [
      implement(agentsContract, {
        bridgeInfo: () => bridgeOf(ctx).info(),
        bridgeStart: ({ id, mode }) => bridgeOf(ctx).start(id, mode),
        bridgeStop: ({ id }) => bridgeOf(ctx).stop(id),
        bridgeTurn: ({ id, prompt, since }) => readTurn(id, prompt, since),
        feed: ({ agentId, limit }) => svc.feed(limit, agentId),
        overview: () => svc.overview(),
        galaxy: () => svc.galaxy(),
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
        mailboxAuto: (x) => outboxService(ctx).setAuto(boxOf(x), x.on),
        mailboxAdd: ({ region }) => outboxService(ctx).addMailbox(region),
        mailboxRemove: ({ id }) => outboxService(ctx).removeMailbox(id),
        outbox: () => outboxService(ctx).items(),
        outboxSend: ({ id }) => outboxService(ctx).send(id, true),
        outboxSkip: ({ id }) => outboxService(ctx).skip(id),
        outboxRelease: ({ id }) => outboxService(ctx).release(id),
        outboxReleaseClean: () => outboxService(ctx).releaseClean(),
        feedbackAdd: ({ agentId, taskId, verdict, note }) => svc.addFeedback(agentId, taskId, verdict, note),
        decisions: ({ limit }) => svc.decisions(limit),
        agentTune: ({ id, goal, rules, reset }) => svc.tune(id, goal, rules, reset),
        agentPrefer: ({ id, slot }) => svc.setPrefer(id, slot),
        proposals: () => svc.proposals(),
        routines: () => svc.routines(),
        routineOff: ({ id }) => {
          svc.routineOff(id);
          return { ok: true as const };
        },
        proposalAct: ({ id, approve }) => {
          svc.proposalAct(id, approve);
          return { ok: true as const };
        },
        leash: () => ({ ...svc.leash(), parallel: svc.parallel() }),
        leashSet: ({ cap, parallel }) => {
          if (cap !== undefined) svc.setMeta('beats_cap', String(cap));
          if (parallel !== undefined) svc.setMeta('parallel', String(parallel));
          return { ...svc.leash(), parallel: svc.parallel() };
        },
        brief: ({ agentId, taskId }) => svc.brief(agentId, taskId, reader(ctx)),
        engines,
        engineSave: ({ apiKey, ...engine }) => {
          svc.saveEngine(engine);
          if (apiKey) ctx.secrets.set(keyOf(engine.slot), apiKey);
          return engines();
        },
        engineRemove: ({ slot }) => {
          svc.removeEngine(slot);
          ctx.secrets.clear(keyOf(slot));
          return engines();
        },
        engineModels: ({ slot }) => runner.models(slot),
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
        mediaFetch: async ({ url }) => ({ dataUrl: await webImage((u, i) => fetch(u, i), url) }),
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
        away: () => svc.away(),
        twitch: () => twitchStatus(),
        awaySeen: () => {
          svc.markSeen();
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
    return [
      defineAction({
        kind: 'agent.task',
        module: 'agents',
        outbound: false,
        assistant: true,
        schema: z.object({ agent: z.string().trim().min(1).max(40), title: z.string().trim().min(1).max(200), brief: z.string().max(4000).default('') }),
        describe: (p) => ({ title: `Задача агенту «${p.agent}»: ${truncate(p.title, 80)}`, preview: p.brief }),
        execute: (p) => {
          const target = svc.overview().find((a) => a.slug === p.agent);
          if (!target) throw new Error(`нет агента «${p.agent}»; есть: ${svc.overview().map((a) => a.slug).join(', ')}`);
          return `поставлена задача #${svc.createTask(target.id, p.title, p.brief).id} для «${target.name}»`;
        },
        autonomy: {
          level: 1,
          run: (p) => {
            const target = svc.overview().find((a) => a.slug === p.agent);
            if (!target) throw new Error(`нет агента «${p.agent}»`);
            const task = svc.createTask(target.id, p.title, p.brief);
            return { message: `задача #${task.id} для «${target.name}»`, undo: { taskId: task.id } };
          },
          undo: (data) => {
            const { taskId } = data as { taskId: number };
            return svc.deleteQueuedTask(taskId) ? `задача #${taskId} снята` : `задача #${taskId} уже в работе, не снимаю`;
          },
        },
      }),
    ];
  },

  tools: () => [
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
        const paused = t.db.get<{ value: string }>("SELECT value FROM agent_meta WHERE key = 'paused'")?.value === '1';
        return {
          paused,
          tasks: Object.fromEntries(counts.map((c) => [c.status, c.n])),
          running_or_waiting: live,
          engines: engines.map((e) => ({ name: e.name, model: e.model, enabled: e.enabled === 1, today: `${e.day_req}${e.req_cap ? `/${e.req_cap}` : ''} запросов, ${e.day_tokens}${e.token_cap ? `/${e.token_cap}` : ''} токенов`, resting_until: e.cooldown_until })),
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
  ],

  start: (ctx) => {
    ctx.log.info('agents: office ready');
    voiceService(ctx).warm();
  },

  stop: () => stopSharedVoice(),

  tick: (ctx) => {
    const svc = agentsService(ctx);
    // in the shared team only the main computer makes the daily tasks, sends mail and reads the replies:
    // two computers doing it would write every letter twice
    if (sendsOutside(ctx.team)) {
      svc.dailyRoutines();
      void outboxService(ctx)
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
    if (svc.meta('autorun') !== '1') return;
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
