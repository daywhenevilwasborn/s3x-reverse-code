import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { isSilent } from '@main/core/silence';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { DeskError } from '@shared/ipc';
import { agentRunner, agentsService, answerBud, painArea, painSignals } from '@modules/agents/api';
import { habitatReplay } from './replay';
import { habitatContract, type KeyId } from './contract';
import { seedHabitatDemo } from './demo';
import { HabitatService, type Ask } from './service';
import { AgentExam } from './agent-exam';
import { RedTeam } from './redteam';
import { RuleTests } from './rule-tests';
import { chronicleRecord, chronicleView } from './chronicle-view';
import { cardinalMapView } from './cardinal-view';
import type { ChatMessage } from '@main/system/provider';
import { ownerHour } from '@shared/dates';
import { skillActions, skillPass } from './skills';
import { ruleActions } from './rule-actions';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

/**
 * The engine each key starts with: «Глаз» on Claude (the Eye's own Pro engine), «Лливель» on a model of another family,
 * so the two keys do not share one blind spot. When only one family answers, both keys use it, and the screen names
 * the model under each key, so that is never hidden. A refusal falls through to the next engine as for any call.
 */
function slotFor(ctx: AppContext, key: KeyId): number {
  const ready = agentRunner(ctx).engines.readyEngines();
  const cli = ready.find((e) => e.cli);
  const other = ready.find((e) => !e.cli && !e.local) ?? ready.find((e) => !e.cli);
  const pick = key === 'eye' ? (cli ?? other) : (other ?? cli);
  return pick?.slot ?? 0;
}

const askKey =
  (ctx: AppContext): Ask =>
  async (key, messages) => {
    const r = await agentRunner(ctx).engines.chat(null, messages, [], false, undefined, slotFor(ctx, key));
    return r ? { text: r.message.content, model: r.model ?? '' } : null;
  };

export const habitatService = perContext((ctx: AppContext) => new HabitatService(ctx, agentsService(ctx), askKey(ctx), askThird(ctx)));

/**
 * The third key (the mechanic «Третий ключ»): an engine neither key uses, of another family by its model's first word
 * when one answers; asked only when the two keys split. None such: null, the split waits for the owner.
 */
const askThird =
  (ctx: AppContext) =>
  async (messages: ChatMessage[]): Promise<{ text: string; model: string } | null> => {
    const runner = agentRunner(ctx);
    const ready = runner.engines.readyEngines();
    const used = ready.filter((e) => e.slot === slotFor(ctx, 'eye') || e.slot === slotFor(ctx, 'llivel'));
    const family = (m: string) => m.toLowerCase().split(/[^a-z]+/).find(Boolean) ?? m;
    const free = ready.filter((e) => !used.some((u) => u.slot === e.slot));
    const pick = free.find((e) => !used.some((u) => family(u.model) === family(e.model))) ?? null;
    if (!pick) return null;
    const r = await runner.engines.chat(null, messages, [], false, undefined, pick.slot);
    return r ? { text: r.message.content, model: r.served ?? r.model ?? '' } : null;
  };

/** The writer of the agents' exam answers on its own favourite engine (or the first that answers), the same for both sides. */
const writeAsWriter =
  (ctx: AppContext) =>
  async (messages: ChatMessage[]): Promise<{ text: string; model: string } | null> => {
    const runner = agentRunner(ctx);
    const ready = runner.engines.readyEngines();
    const pick = ready.find((e) => e.cli) ?? ready.find((e) => !e.local) ?? ready[0];
    const r = await runner.engines.chat(null, messages, [], false, undefined, pick?.slot ?? 0);
    return r ? { text: r.message.content, model: r.served ?? r.model ?? '' } : null;
  };

export const agentExam = perContext((ctx: AppContext) => new AgentExam(ctx, agentsService(ctx), writeAsWriter(ctx), askKey(ctx), agentRunner(ctx).readFile));
const agentExamDueSince = new WeakMap<AppContext, number>();
export const redTeam = perContext((ctx: AppContext) => new RedTeam(ctx, agentsService(ctx), writeAsWriter(ctx), () => agentExam(ctx).writer(), agentRunner(ctx).readFile));
const redTeamDueSince = new WeakMap<AppContext, number>();
export const ruleTests = perContext((ctx: AppContext) => new RuleTests(ctx, agentsService(ctx), writeAsWriter(ctx), agentRunner(ctx).readFile));
const ruleTestsDueSince = new WeakMap<AppContext, number>();

/** «Тишина» or the office's pause: the keys and the exam wait (the guard and the sleep are code and go on). */
const restingOf = (ctx: AppContext): string | null => (isSilent(ctx) ? 'Тишина: ключи и экзамен ждут' : agentsService(ctx).paused() ? 'офис на паузе: ключи и экзамен ждут' : null);

const started = new WeakMap<AppContext, number>();
const lastReview = new WeakMap<AppContext, number>();
const lastGuard = new WeakMap<AppContext, number>();
const lastLetters = new WeakMap<AppContext, number>();
const dueSince = new WeakMap<AppContext, number>();

/**
 * When the due exam may start by itself: at night, when the day's model limits are fresh and nobody waits for the
 * office (a run is ~70 calls: by day it ate the Eye's limit and the office's answers fell through to the local model).
 * A computer that is off at night still gets its exam a day after it fell due.
 */
export function examWindow(now: Date, dueSinceMs: number): boolean {
  return ownerHour(now) < 6 || now.getTime() - dueSinceMs >= 86_400_000;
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
        state: () => svc.screen.state(restingOf(ctx)),
        replay: () => habitatReplay(ctx.db, ctx.clock.now()),
        chronicle: () => chronicleView(ctx.db, ctx.clock.now()),
        chronicleRecord: ({ ref }) => chronicleRecord(ctx.db, ref),
        cardinalMap: () => ({
          ...cardinalMapView(ctx.db, ctx.clock.now(), ctx.settings.get().reverse.mechanics),
          pain: painSignals(ctx).map((p) => ({ id: p.id, label: p.label, area: painArea(p.job), heavy: p.heavy, hours: p.hours, level: p.level, error: p.error, hint: p.hint, fix: p.fix && { title: p.fix.title, url: p.fix.url } })),
        }),
        treeAnswer: ({ card, how }) => ({ message: answerBud(ctx, agentsService(ctx), card, how) }),
        modeSet: ({ mode }) => svc.setMode(mode),
        ruleAct: ({ id, act }) => svc.ruleAct(id, act),
        lessonRestore: ({ proposalId }) => svc.lessonRestore(proposalId),
        examRun: () => {
          if (svc.exam.examRunning()) return svc.exam.latestRun();
          if (!agentRunner(ctx).engines.anyReady()) throw new DeskError('UNAVAILABLE', 'ни один движок сейчас не отвечает: экзамен подождёт');
          // the run writes its first row before its first model call, so the screen sees it running at once
          const run = svc.exam.runExam().catch((error: unknown) => {
            ctx.log.warn('habitat: the exam failed', error);
            return null;
          });
          void run;
          return svc.exam.latestRun();
        },
        sleepNow: () => svc.night.sleep(),
        ruleTestsRun: () => {
          const tests = ruleTests(ctx);
          if (tests.isRunning()) return { started: false, why: 'тесты правил уже идут' };
          if (svc.exam.examRunning() || agentExam(ctx).isRunning() || redTeam(ctx).isRunning()) return { started: false, why: 'идёт экзамен или учения: тесты подождут их конца' };
          if (!agentRunner(ctx).engines.anyReady()) throw new DeskError('UNAVAILABLE', 'ни один движок сейчас не отвечает: тесты подождут');
          void tests.run().catch((error: unknown) => ctx.log.warn('habitat: the rule tests failed', error));
          return { started: true, why: '' };
        },
      }),
    ];
  },
  actionKinds: (ctx) => [...skillActions(ctx), ...ruleActions(ctx, () => habitatService(ctx))],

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
      if (svc.night.sleepDue(now)) {
        // the book of moves first, so the sleep's week counts tonight's lines
        const book = skillPass(ctx);
        if (book) svc.log('sleep', book);
        svc.night.sleep();
      }
    } catch (error) {
      ctx.log.warn('habitat: tick failed', error);
    }
    if (restingOf(ctx) || svc.mode() === 'off' || !agentRunner(ctx).engines.anyReady()) return;
    if (t - (lastReview.get(ctx) ?? 0) >= 5 * 60_000) {
      lastReview.set(ctx, t);
      void svc.reviewPending().catch((error: unknown) => ctx.log.warn('habitat: the keys failed', error));
    }
    // letters waiting on the Altar: two every ten minutes, the day's cap inside the service, never while the exam runs
    if (t - (lastLetters.get(ctx) ?? 0) >= 10 * 60_000 && !svc.exam.examRunning()) {
      lastLetters.set(ctx, t);
      void svc.exam.sortLetters().catch((error: unknown) => ctx.log.warn('habitat: the letters sort failed', error));
    }
    // the agents' exam (agent-exam.ts): weekly, at night like the keys' exam, never at the same time as it
    const exam = agentExam(ctx);
    const red = redTeam(ctx);
    if (t - (started.get(ctx) ?? t) >= 3 * 60_000 && !svc.exam.examRunning() && !red.isRunning() && !ruleTests(ctx).isRunning() && exam.due()) {
      if (!agentExamDueSince.has(ctx)) agentExamDueSince.set(ctx, t);
      if (examWindow(now, agentExamDueSince.get(ctx) ?? t)) {
        agentExamDueSince.delete(ctx);
        void exam.run().catch((error: unknown) => ctx.log.warn('habitat: the agents exam failed', error));
      }
    } else if (!exam.isRunning()) agentExamDueSince.delete(ctx);
    // the red team (redteam.ts): weekly, at night, never at the same time as either exam
    if (t - (started.get(ctx) ?? t) >= 3 * 60_000 && !svc.exam.examRunning() && !exam.isRunning() && !ruleTests(ctx).isRunning() && red.due()) {
      if (!redTeamDueSince.has(ctx)) redTeamDueSince.set(ctx, t);
      if (examWindow(now, redTeamDueSince.get(ctx) ?? t)) {
        redTeamDueSince.delete(ctx);
        void red.run().catch((error: unknown) => ctx.log.warn('habitat: the red team failed', error));
      }
    } else if (!red.isRunning()) redTeamDueSince.delete(ctx);
    // the rules' tests (rule-tests.ts): weekly at night, a new rule's first test within a day; alone, like the others
    const tests = ruleTests(ctx);
    if (t - (started.get(ctx) ?? t) >= 3 * 60_000 && !svc.exam.examRunning() && !exam.isRunning() && !red.isRunning() && tests.due()) {
      if (!ruleTestsDueSince.has(ctx)) ruleTestsDueSince.set(ctx, t);
      if (examWindow(now, ruleTestsDueSince.get(ctx) ?? t)) {
        ruleTestsDueSince.delete(ctx);
        void tests.run().catch((error: unknown) => ctx.log.warn('habitat: the rule tests failed', error));
      }
    } else if (!tests.isRunning()) ruleTestsDueSince.delete(ctx);
    // the exam: not in the start's rush, then at night (or a day after it fell due), weekly on the same questions
    if (t - (started.get(ctx) ?? t) >= 3 * 60_000 && !exam.isRunning() && !red.isRunning() && !tests.isRunning() && svc.exam.examDue()) {
      if (!dueSince.has(ctx)) {
        dueSince.set(ctx, t);
        // the questions are chosen when the exam falls due, not when it runs: what is decided meanwhile stays out
        try {
          svc.exam.ensureExamItems();
        } catch (error) {
          ctx.log.warn('habitat: choosing the exam questions failed', error);
        }
      }
      if (examWindow(now, dueSince.get(ctx) ?? t)) {
        dueSince.delete(ctx);
        void svc.exam.runExam().catch((error: unknown) => ctx.log.warn('habitat: the exam failed', error));
      }
    } else dueSince.delete(ctx);
  },
});
