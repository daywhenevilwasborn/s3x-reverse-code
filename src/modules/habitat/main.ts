import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { isSilent } from '@main/core/silence';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { DeskError } from '@shared/ipc';
import { agentRunner, agentsService } from '@modules/agents/main';
import { habitatContract, type KeyId } from './contract';
import { seedHabitatDemo } from './demo';
import { HabitatService, type Ask } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

/**
 * The engine each key starts with: «Глаз» on Claude (the Eye's own Pro engine), «Лливель» on a model of another family,
 * so the two keys do not share one blind spot. When only one family answers, both keys use it, and the screen names
 * the model under each key, so that is never hidden. A refusal falls through to the next engine as for any call.
 */
function slotFor(ctx: AppContext, key: KeyId): number {
  const ready = agentRunner(ctx).readyEngines();
  const cli = ready.find((e) => e.cli);
  const other = ready.find((e) => !e.cli && !e.local) ?? ready.find((e) => !e.cli);
  const pick = key === 'eye' ? (cli ?? other) : (other ?? cli);
  return pick?.slot ?? 0;
}

const askKey =
  (ctx: AppContext): Ask =>
  async (key, messages) => {
    const r = await agentRunner(ctx).chat(null, messages, [], false, undefined, slotFor(ctx, key));
    return r ? { text: r.message.content, model: r.model ?? '' } : null;
  };

export const habitatService = perContext((ctx: AppContext) => new HabitatService(ctx, agentsService(ctx), askKey(ctx)));

/** «Тишина» or the office's pause: the keys and the exam wait (the guard and the sleep are code and go on). */
const restingOf = (ctx: AppContext): string | null => (isSilent(ctx) ? 'Тишина: ключи и экзамен ждут' : agentsService(ctx).paused() ? 'офис на паузе: ключи и экзамен ждут' : null);

const started = new WeakMap<AppContext, number>();
const lastReview = new WeakMap<AppContext, number>();
const lastGuard = new WeakMap<AppContext, number>();
const lastLetters = new WeakMap<AppContext, number>();
const dueSince = new WeakMap<AppContext, number>();

/**
 * When the due exam may start by itself: at night, when the day's model limits are fresh and nobody waits for the
 * office (a run is ~50 calls: by day it ate the Eye's limit and the office's answers fell through to the local model).
 * A computer that is off at night still gets its exam a day after it fell due.
 */
export function examWindow(now: Date, dueSinceMs: number): boolean {
  return now.getHours() < 6 || now.getTime() - dueSinceMs >= 86_400_000;
}

export default defineModule({
  id: 'habitat',
  migrations,
  init: (ctx) => habitatService(ctx).recover(),
  seedDemo: (ctx) => seedHabitatDemo(ctx),
  ipc: (ctx) => {
    const svc = habitatService(ctx);
    return [
      implement(habitatContract, {
        state: () => svc.state(restingOf(ctx)),
        modeSet: ({ mode }) => svc.setMode(mode),
        ruleAct: ({ id, act }) => svc.ruleAct(id, act),
        lessonRestore: ({ proposalId }) => svc.lessonRestore(proposalId),
        examRun: () => {
          if (svc.examRunning()) return svc.latestRun();
          if (!agentRunner(ctx).anyReady()) throw new DeskError('UNAVAILABLE', 'ни один движок сейчас не отвечает: экзамен подождёт');
          // the run writes its first row before its first model call, so the screen sees it running at once
          const run = svc.runExam().catch((error: unknown) => {
            ctx.log.warn('habitat: the exam failed', error);
            return null;
          });
          void run;
          return svc.latestRun();
        },
        sleepNow: () => svc.sleep(),
      }),
    ];
  },
  tick: (ctx, now) => {
    const svc = habitatService(ctx);
    const t = now.getTime();
    if (!started.has(ctx)) started.set(ctx, t);
    try {
      // the owner's decisions on the Altar (one query), the guard every ten minutes, the sleep once a day after 3:00
      svc.track();
      if (t - (lastGuard.get(ctx) ?? 0) >= 10 * 60_000) {
        lastGuard.set(ctx, t);
        svc.evaluateTrials();
      }
      if (svc.sleepDue(now)) svc.sleep();
    } catch (error) {
      ctx.log.warn('habitat: tick failed', error);
    }
    if (restingOf(ctx) || svc.mode() === 'off' || !agentRunner(ctx).anyReady()) return;
    if (t - (lastReview.get(ctx) ?? 0) >= 5 * 60_000) {
      lastReview.set(ctx, t);
      void svc.reviewPending().catch((error: unknown) => ctx.log.warn('habitat: the keys failed', error));
    }
    // letters waiting on the Altar: two every ten minutes, the day's cap inside the service, never while the exam runs
    if (t - (lastLetters.get(ctx) ?? 0) >= 10 * 60_000 && !svc.examRunning()) {
      lastLetters.set(ctx, t);
      void svc.sortLetters().catch((error: unknown) => ctx.log.warn('habitat: the letters sort failed', error));
    }
    // the exam: not in the start's rush, then at night (or a day after it fell due), weekly on the same questions
    if (t - (started.get(ctx) ?? t) >= 3 * 60_000 && svc.examDue()) {
      if (!dueSince.has(ctx)) {
        dueSince.set(ctx, t);
        // the questions are chosen when the exam falls due, not when it runs: what is decided meanwhile stays out
        try {
          svc.ensureExamItems();
        } catch (error) {
          ctx.log.warn('habitat: choosing the exam questions failed', error);
        }
      }
      if (examWindow(now, dueSince.get(ctx) ?? t)) {
        dueSince.delete(ctx);
        void svc.runExam().catch((error: unknown) => ctx.log.warn('habitat: the exam failed', error));
      }
    } else dueSince.delete(ctx);
  },
});
