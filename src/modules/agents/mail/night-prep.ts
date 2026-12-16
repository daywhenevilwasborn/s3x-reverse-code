import { z } from 'zod';
import { defineAction, type ActionKind } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { ownerHour, toDayKey } from '@shared/dates';
import { leadsService } from '@modules/leads/api';
import { PRESEND_MARK } from './outbox';

/**
 * The night prepares the day (the mechanic «Ночь готовит день»). The letters released for sending wait for their
 * window; their last look at the lead's site comes right before each goes. Once a night, between NIGHT.from and
 * NIGHT.to (the owner's hours), the next letters to go get that look ahead of time: a letter whose fact no longer holds
 * is held now with the reason, so the morning starts with it on the review instead of finding it at the send. The look
 * at the send stays as it is. A hold here is a system change with an undo (the letter goes back to «ready»).
 */
export const NIGHT = { from: 2, to: 6, letters: 25 } as const;

export function nightPrepActions(ctx: AppContext): ActionKind[] {
  return [
    defineAction({
      kind: 'mech.night.hold',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ id: z.number().int().positive(), reason: z.string().max(400) }),
      describe: (p) => ({ title: `Ночная перепроверка: письмо #${p.id} задержано`, preview: p.reason }),
      execute: (p) => p.reason,
      autonomy: {
        level: 4,
        run: (p) => {
          ctx.db
            .prepare("UPDATE agent_outbox SET status = 'held', issues = ?, error = ? WHERE id = ? AND status = 'ready'")
            .run(`ночью перед отправкой: ${p.reason}`, `${PRESEND_MARK} ${p.reason}`, p.id);
          return { message: `письмо #${p.id} задержано: ${p.reason}`, undo: { id: p.id } };
        },
        undo: (data) => {
          const { id } = data as { id: number };
          ctx.db.prepare("UPDATE agent_outbox SET status = 'ready', issues = '', error = '' WHERE id = ? AND status = 'held'").run(id);
          return `письмо #${id} снова готово к отправке`;
        },
      },
    }),
  ];
}

/** Once a night: the next letters to go get their last look early. Returns how many were held. */
export async function nightPrep(ctx: AppContext, now: Date, silent: boolean): Promise<number> {
  if (silent || !ctx.settings.get().reverse.mechanics.nightPrep) return 0;
  const h = ownerHour(now);
  const day = toDayKey(now);
  if (h < NIGHT.from || h >= NIGHT.to || ctx.state.get('mail.nightprep.day') === day) return 0;
  ctx.state.set('mail.nightprep.day', day);
  const rows = ctx.db.prepare("SELECT id, lead_id AS leadId, subject, body FROM agent_outbox WHERE status = 'ready' ORDER BY id LIMIT ?").all(NIGHT.letters) as { id: number; leadId: number; subject: string; body: string }[];
  const leads = leadsService(ctx);
  let held = 0;
  for (const r of rows) {
    if (!leads.find(r.leadId)) continue;
    const verdict = await leads.site.recheckBeforeSend(r.leadId, r.body, r.subject).catch(() => null);
    // a network error at night is no verdict: the look at the send decides
    if (!verdict || verdict.ok || /не удалось перепроверить/.test(verdict.reason)) continue;
    if (ctx.actions.systemChange('mech.night.hold', { id: r.id, reason: verdict.reason.slice(0, 400) })) held++;
  }
  ctx.activity.add('agents', 'mail.nightprep', { checked: rows.length, held });
  return held;
}
