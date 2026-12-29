import { join } from 'node:path';
import { DeskError } from '@shared/ipc';
import type { SecretKey } from '@shared/secrets';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { registerProvider } from '@main/system/factory';
import { webImage } from '@main/web/page';
import { backgroundPass, warmUp } from './background';
import { BridgeClient, readTurn } from './bridge';
import { qualityReport } from './cardinal/quality';
import { selfdevOn } from './cardinal/system-learning';
import { agentTrust } from './cardinal/trust';
import { agentsContract } from './contract';
import { letterDossier } from './mail/dossier';
import type { MailboxId } from './mail/outbox-types';
import { actionKinds } from './proposals';
import { lastTrial } from './run/engine-actions';
import { TRIAL_META } from './run/engine-trial';
import { OfficeProvider } from './run/office-provider';
import { agentRunner, agentsService, outboxService, reader, voiceService } from './services';
import { officeTools } from './tools';
import { twitchStatus } from './twitch';
import { stopSharedVoice } from './voice';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

/** The mailbox a call names: its id, or a region = the region's first mailbox. */
const boxOf = (x: { id?: MailboxId | undefined; region?: 'us' | 'pl' | undefined }): MailboxId => {
  const id = x.id ?? x.region;
  if (!id) throw new DeskError('VALIDATION', 'какой ящик?');
  return id;
};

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
        mailboxes: () => outboxService(ctx).boxes.list(),
        mailboxSave: (input) => outboxService(ctx).boxes.save(input),
        mailboxClearPassword: (x) => outboxService(ctx).boxes.clearPassword(boxOf(x)),
        mailboxVerify: (x) => outboxService(ctx).boxes.verify(boxOf(x)),
        mailboxTest: (x) => outboxService(ctx).boxes.testSend(boxOf(x), x.to, x.copyOf),
        placementTest: (x) => outboxService(ctx).boxes.placementTest(boxOf(x), x.to),
        placementMark: (x) => outboxService(ctx).boxes.placementMark(boxOf(x), x.at, x.where),
        mailboxAuto: (x) => outboxService(ctx).boxes.setAuto(boxOf(x), x.on),
        mailboxAdd: ({ region }) => outboxService(ctx).boxes.add(region),
        mailboxRemove: ({ id }) => outboxService(ctx).boxes.remove(id),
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
        engineTrial: () => lastTrial(svc.meta(TRIAL_META)),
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

  actionKinds,

  tools: officeTools,

  start: warmUp,

  stop: () => stopSharedVoice(),

  tick: backgroundPass,
});
