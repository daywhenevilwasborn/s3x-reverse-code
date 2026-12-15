import { z } from 'zod';
import { defineAction, type ActionKind } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { ownerCard, PAIN, PainLadder } from './pain';

// The pain ladder's steps as reversible system changes (core/actions.ts `systemChange`), and the pass that takes the
// steps due. The ladder itself is pain.ts.

const ladderOf = (ctx: AppContext): PainLadder => new PainLadder(ctx.db, () => ctx.clock.now());

export function painActions(ctx: AppContext): ActionKind[] {
  return [
    defineAction({
      kind: 'mech.pain.ask',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ id: z.number().int().positive(), error: z.string().max(400), hint: z.string().max(400) }),
      describe: (p) => ({ title: `Сигнал боли #${p.id}: система ищет починку`, preview: p.error }),
      execute: (p) => ladderOf(ctx).ask(p.id, p.error, p.hint).message,
      autonomy: {
        level: 4,
        run: (p) => ladderOf(ctx).ask(p.id, p.error, p.hint),
        undo: (data) => ladderOf(ctx).undoAsk(data as { id: number; questionId: number | null; fresh: boolean }),
      },
    }),
    defineAction({
      kind: 'mech.pain.owner',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ id: z.number().int().positive(), title: z.string().max(200), body: z.string().max(300) }),
      describe: (p) => ({ title: `Сигнал боли #${p.id} → владельцу`, preview: p.title }),
      execute: (p) => ladderOf(ctx).owner(p.id).message,
      autonomy: {
        level: 4,
        run: (p) => {
          const done = ladderOf(ctx).owner(p.id);
          ctx.notifier.show({ title: p.title, body: p.body, kind: 'system', tone: 'new', target: { screen: 'habitat' } });
          return done;
        },
        undo: (data) => ladderOf(ctx).undoOwner(data as { id: number; was: string | null }),
      },
    }),
  ];
}

/**
 * One pass of the ladder (every 15 minutes with the stall guard): open and close episodes against the broken jobs, then
 * take the steps due. Off («Механики» → «Сигнал боли») or in «Тишина»: episodes are still matched, no step is taken.
 * Returns how many steps were taken.
 */
export function painPass(ctx: AppContext, silent: boolean): number {
  const ladder = ladderOf(ctx);
  const broken = ctx.health.broken();
  const due = ladder.sync(broken);
  if (silent || !ctx.settings.get().reverse.mechanics.painLadder) return 0;
  const signals = new Map(ladder.list(broken).map((s) => [s.id, s]));
  let taken = 0;
  let cards = 0;
  for (const d of due) {
    const s = signals.get(d.id);
    if (!s) continue;
    if (d.step === 'ask') {
      if (ctx.actions.systemChange('mech.pain.ask', { id: s.id, error: s.error.slice(0, 400), hint: s.hint.slice(0, 400) }) !== null) taken += 1;
    } else if (cards < PAIN.ownerPerPass) {
      cards += 1;
      if (ctx.actions.systemChange('mech.pain.owner', { id: s.id, ...ownerCard(s) }) !== null) taken += 1;
    }
  }
  return taken;
}

/** The open troubles with their level, for «Среда» and the headquarters. */
export const painSignals = (ctx: AppContext) => ladderOf(ctx).list(ctx.health.broken());
