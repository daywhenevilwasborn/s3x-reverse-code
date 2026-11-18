import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { sendsOutside } from '@main/core/team';
import { frontofficeContract } from './contract';
import { callerLink, DESK_URL, syncDesk, type DeskState } from './desk-sync';
import { FrontOfficeService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const frontofficeService = perContext((ctx: AppContext) => new FrontOfficeService(ctx));

/** when the background asked the assistant last (a busy assistant is tried again every few minutes, not every tick) */
let lastTry = 0;
let busy = false;

/** the online caller's desk: exchanged every 3 minutes from the main computer */
const desk = { hash: '', at: 0, tried: 0, busy: false, lastAt: '', lastError: '', took: 0, pushed: 0 };

function deskState(ctx: AppContext): DeskState {
  const secret = ctx.secrets.get('calldesk.secret');
  return { configured: !!secret, url: DESK_URL, link: secret ? callerLink(secret) : '', lastAt: desk.lastAt, lastError: desk.lastError, took: desk.took, pushed: desk.pushed };
}

async function deskRound(ctx: AppContext, now: Date): Promise<DeskState> {
  const secret = ctx.secrets.get('calldesk.secret');
  if (!secret || desk.busy) return deskState(ctx);
  desk.busy = true;
  desk.tried = now.getTime();
  const svc = frontofficeService(ctx);
  try {
    const r = await syncDesk(
      {
        prospects: () => svc.board().prospects,
        has: (id) => svc.has(id),
        setStatus: (id, status, note, by) => void svc.setStatus(id, status, note, by),
      },
      ctx.http,
      secret,
      now,
      desk,
    );
    desk.took += r.took;
    if (r.pushed !== null) desk.pushed = r.pushed;
    desk.lastAt = now.toISOString();
    desk.lastError = '';
    ctx.health.ok('frontoffice.desk', 'кабинет звонящего (онлайн)');
  } catch (error) {
    desk.lastError = String(error instanceof Error ? error.message : error).slice(0, 200);
    ctx.health.fail('frontoffice.desk', 'кабинет звонящего (онлайн)', { error: desk.lastError, hint: 'отметки друга ждут в кабинете, ничего не потеряно; повторю через 3 минуты', after: 3 });
  } finally {
    desk.busy = false;
  }
  return deskState(ctx);
}

export default defineModule({
  id: 'frontoffice',
  migrations,
  tick: (ctx, now) => {
    // only the main computer talks to the desk: two computers would take the same marks twice
    if (sendsOutside(ctx.team) && now.getTime() - desk.tried >= 3 * 60_000) void deskRound(ctx, now);
    if (busy || now.getTime() - lastTry < 4 * 60_000) return;
    const svc = frontofficeService(ctx);
    const m = svc.pendingMarket();
    if (!m || !svc.hasEngine()) {
      // nothing to ask: read again the sites of companies found before the site check existed (a few at a time)
      lastTry = now.getTime();
      busy = true;
      void svc
        .recheckSites(4)
        .catch(() => 0)
        .finally(() => (busy = false));
      return;
    }
    lastTry = now.getTime();
    busy = true;
    svc
      .ask(m.niche, m.city)
      .then(() => ctx.health.ok('frontoffice.ai', 'ревизор ИИ (фронт-офис)'))
      .catch((error: unknown) => ctx.health.fail('frontoffice.ai', 'ревизор ИИ (фронт-офис)', { error: String(error instanceof Error ? error.message : error).slice(0, 160), hint: 'лимит Mistral: повторю сам через несколько минут', after: 5 }))
      .finally(() => (busy = false));
  },
  ipc: (ctx) => {
    const svc = frontofficeService(ctx);
    return [
      implement(frontofficeContract, {
        board: () => svc.board(),
        run: ({ niche, city, limit }) => svc.run(niche, city, limit),
        ask: ({ niche, city }) => svc.ask(niche, city),
        refresh: () => svc.refresh(),
        setStatus: ({ id, status, note, by }) => svc.setStatus(id, status, note, by),
        judgeBrief: ({ id, ok, why }) => svc.judgeBrief(id, ok, why),
        unflag: ({ id }) => svc.unflag(id),
        deskState: () => deskState(ctx),
        deskSync: () => deskRound(ctx, ctx.clock.now()),
        remove: ({ id }) => {
          svc.remove(id);
          return { ok: true as const };
        },
      }),
    ];
  },
});
