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
 * A letter the owner let go after such a hold is left alone, as at the send: he has read the reason and decided. The night
 * used to hold it again, every night, so his «yes» never got it out.
 */
export const NIGHT = { from: 2, to: 6, letters: 25, stale: 10 } as const;

/** A letter held by a look that found only its PageSpeed figures out of date (the site still slow). */
const STALE_HOLD = `${PRESEND_MARK} цифры в письме устарели: сейчас PageSpeed%`;

type Row = { status: string; body: string; issues: string; error: string; approved_by?: string; approved_at?: string | null; approved?: string };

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
    // the site is as slow as the letter says, only its figures moved: the letter takes today's numbers, and one held
    // for that alone goes back to the queue (23.12). The undo puts back the old text and, for a held one, the hold.
    defineAction({
      kind: 'mech.night.refresh',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ id: z.number().int().positive(), body: z.string().min(1).max(8000), note: z.string().max(400) }),
      describe: (p) => ({ title: `Ночная перепроверка: у письма #${p.id} обновлены цифры`, preview: p.note }),
      execute: (p) => p.note,
      autonomy: {
        level: 4,
        run: (p) => {
          const prev = ctx.db.prepare('SELECT status, body, issues, error, approved_by, approved_at, approved, to_addr, subject FROM agent_outbox WHERE id = ?').get(p.id) as (Row & { to_addr: string; subject: string }) | undefined;
          if (!prev || (prev.status !== 'ready' && prev.status !== 'held')) throw new Error(`письмо #${p.id} уже не в очереди`);
          ctx.db.prepare("UPDATE agent_outbox SET status = 'ready', body = ?, issues = '', error = '' WHERE id = ?").run(p.body, p.id);
          // a letter nobody had let go yet is let go by this rule; one the owner let go keeps his «yes» (the dossier shows the new figures)
          if (!prev.approved_by)
            ctx.db.prepare("UPDATE agent_outbox SET approved_by = 'code', approved_at = ?, approved = ? WHERE id = ?").run(ctx.clock.now().toISOString(), JSON.stringify({ to: prev.to_addr, subject: prev.subject, body: p.body }), p.id);
          return { message: `письмо #${p.id}: ${p.note}${prev.status === 'held' ? ', снова в очереди' : ''}`, undo: { id: p.id, prev } };
        },
        undo: (data) => {
          const { id, prev } = data as { id: number; prev: Row };
          ctx.db.prepare("UPDATE agent_outbox SET status = ?, body = ?, issues = ?, error = ?, approved_by = ?, approved_at = ?, approved = ? WHERE id = ? AND status = 'ready'").run(prev.status, prev.body, prev.issues, prev.error, prev.approved_by ?? '', prev.approved_at ?? null, prev.approved ?? '', id);
          return `у письма #${id} снова прежний текст${prev.status === 'held' ? ' и задержка' : ''}`;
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
  const rows = ctx.db.prepare("SELECT id, lead_id AS leadId, subject, body FROM agent_outbox WHERE status = 'ready' AND COALESCE(error, '') NOT LIKE ? ORDER BY id LIMIT ?").all(`${PRESEND_MARK}%`, NIGHT.letters) as { id: number; leadId: number; subject: string; body: string }[];
  const leads = leadsService(ctx);
  let held = 0;
  let refreshed = 0;
  const refresh = (id: number, body: string, note: string): void => {
    if (ctx.actions.systemChange('mech.night.refresh', { id, body, note: note.slice(0, 400) })) refreshed++;
  };
  for (const r of rows) {
    if (!leads.find(r.leadId)) continue;
    const verdict = await leads.site.recheckBeforeSend(r.leadId, r.body, r.subject).catch(() => null);
    if (verdict?.ok && verdict.body && verdict.body !== r.body) refresh(r.id, verdict.body, 'цифры скорости обновлены');
    // a network error at night is no verdict: the look at the send decides
    if (!verdict || verdict.ok || /не удалось перепроверить/.test(verdict.reason)) continue;
    if (ctx.actions.systemChange('mech.night.hold', { id: r.id, reason: verdict.reason.slice(0, 400) })) held++;
  }
  // letters held only because their figures had moved: a fresh look, and back to the queue with today's numbers
  const stale = ctx.db.prepare("SELECT id, lead_id AS leadId, subject, body FROM agent_outbox WHERE status = 'held' AND error LIKE ? ORDER BY id LIMIT ?").all(STALE_HOLD, NIGHT.stale) as { id: number; leadId: number; subject: string; body: string }[];
  for (const r of stale) {
    if (!leads.find(r.leadId)) continue;
    const verdict = await leads.site.recheckBeforeSend(r.leadId, r.body, r.subject).catch(() => null);
    if (verdict?.ok) refresh(r.id, verdict.body ?? r.body, verdict.body ? 'цифры скорости обновлены' : 'цифры письма снова совпадают с сайтом');
  }
  ctx.activity.add('agents', 'mail.nightprep', { checked: rows.length + stale.length, held, refreshed });
  return held;
}
