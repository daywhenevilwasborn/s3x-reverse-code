import { z } from 'zod';
import { truncate } from '@shared/text';
import { type ActionKind, defineAction } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { agentRunner, agentsService } from '../services';
import { TRIAL_META, type TrialReport } from './engine-trial';

const zSlot = z.number().int().min(1).max(24);
const zModel = z.string().trim().min(1).max(120).regex(/^[\w@./:-]+$/, 'имя модели, как его пишет площадка');

interface Before {
  slot: number;
  model: string;
  lastError: string;
  cooldownUntil: string | null;
}

/** From a terminal: try models on a slot's stored key, and put the better one into the slot (with a way back). */
export function engineActions(ctx: AppContext): ActionKind[] {
  const svc = agentsService(ctx);
  const changed = () => ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
  const row = (slot: number) => {
    const e = svc.engineBook.engineRows().find((x) => x.slot === slot);
    if (!e) throw new Error(`движка №${slot} нет`);
    return e;
  };
  const setModel = (slot: number, model: string, lastError = '', cooldownUntil: string | null = null): void => {
    ctx.db.prepare('UPDATE agent_engines SET model = ?, last_error = ?, cooldown_until = ? WHERE slot = ?').run(model, lastError, cooldownUntil, slot);
    changed();
  };
  const start = (p: { slot: number; models: string[] }) => {
    row(p.slot);
    agentRunner(ctx).engines.trial(p.slot, p.models);
    return { message: `испытание началось: ${p.models.join(', ')}. Итог будет в «Офис → Движки»`, undo: {} };
  };
  return [
    defineAction({
      kind: 'agents.engine_trial',
      module: 'agents',
      outbound: false,
      assistant: true,
      schema: z.object({
        slot: zSlot.describe('the engine slot whose address and stored key are used'),
        models: z.array(zModel).min(1).max(4).describe('candidate model ids of the same provider; the model in the slot is tried with them'),
      }),
      describe: (p) => ({ title: `Испытать модели на движке №${p.slot}`, preview: p.models.join(', ') }),
      execute: (p) => start(p).message,
      // it only asks invented questions and changes no engine: the way back is to forget the report
      autonomy: {
        level: 2,
        run: start,
        undo: () => {
          svc.setMeta(TRIAL_META, '');
          changed();
          return 'итог испытания убран';
        },
      },
    }),
    defineAction({
      kind: 'agents.engine_model',
      module: 'agents',
      outbound: false,
      assistant: true,
      schema: z.object({
        slot: zSlot,
        model: zModel.describe('the model id to put into the slot'),
        why: z.string().trim().min(1).max(300).describe('what the trial showed, in one line'),
      }),
      describe: (p) => ({ title: `Движок №${p.slot}: модель ${p.model}`, preview: p.why }),
      execute: (p) => {
        row(p.slot);
        setModel(p.slot, p.model);
        return `движок №${p.slot}: ${p.model}`;
      },
      autonomy: {
        level: 2,
        run: (p) => {
          const e = row(p.slot);
          const undo: Before = { slot: e.slot, model: e.model, lastError: e.last_error, cooldownUntil: e.cooldown_until };
          setModel(p.slot, p.model);
          return { message: `движок №${p.slot} (${e.name}): ${e.model} → ${p.model}. ${truncate(p.why, 160)}`, undo };
        },
        undo: (data) => {
          const b = data as Before;
          setModel(b.slot, b.model, b.lastError, b.cooldownUntil);
          return `движок №${b.slot}: снова ${b.model}`;
        },
      },
    }),
  ];
}

/** The last trial, for the engines tab; null when there was none. */
export function lastTrial(raw: string | null | undefined): TrialReport | null {
  try {
    return raw ? (JSON.parse(raw) as TrialReport) : null;
  } catch {
    return null;
  }
}
