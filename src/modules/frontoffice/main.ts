import { isSilent } from '@main/core/silence';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { sendsOutside } from '@main/core/team';
import { ru } from '@renderer/i18n/ru';
import { frontofficeContract, type FoStatus } from './contract';
import { callerLink, DESK_URL, isHotChange, syncDesk, type DeskState } from './desk-sync';
import { BUSY_TEXT, FrontOfficeService, nextAskIn } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const frontofficeService = perContext((ctx: AppContext) => new FrontOfficeService(ctx));

/** when the background asked the assistant last (a busy assistant is tried again every few minutes, not every tick) */
let lastTry = 0;
let busy = false;
/** refusals in a row and the time before which the background does not ask again (the limit waits longer each time) */
const ai = { fails: 0, until: 0 };

/** what the background waits for now (read by the tests) */
export function askBackoff(): { fails: number; until: number } {
  return { ...ai };
}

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
  // companies the caller just moved into «interested / demo / won»: the owner hears it at once, a warm call cools in hours
  const hot: { id: number; name: string; status: FoStatus; note: string; lead?: boolean }[] = [];
  try {
    const r = await syncDesk(
      {
        prospects: () => svc.prospects(),
        has: (id) => svc.has(id),
        setStatus: (id, status, note, by) => {
          const before = svc.get(id);
          svc.setStatus(id, status, note, by);
          if (isHotChange(before.status, status)) hot.push({ id, name: before.name, status, note });
        },
        leads: () => svc.deskLeads(),
        mail: (ids) => svc.mailOf(ids),
        setLeadMark: (id, mark, note) => {
          const r = svc.setLeadMark(id, mark, note);
          const status = mark === 'dnc' ? 'no' : mark || 'call';
          if (r && isHotChange((r.before === 'dnc' ? 'no' : r.before || 'call') as FoStatus, status as FoStatus)) hot.push({ id, name: r.name, status: status as FoStatus, note, lead: true });
        },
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
    // said even when the round broke after taking the marks: a mark taken again next round is no longer news
    if (hot.length) ctx.notifier.show({ ...ru.toasts.callerHot(hot), kind: 'signals', target: hot[0]!.lead ? { screen: 'leads', id: hot[0]!.id } : { screen: 'frontoffice', id: hot[0]!.id } });
  }
  return deskState(ctx);
}

export default defineModule({
  id: 'frontoffice',
  migrations,
  tick: (ctx, now) => {
    // only the main computer talks to the desk: two computers would take the same marks twice
    if (sendsOutside(ctx.team) && now.getTime() - desk.tried >= 3 * 60_000) void deskRound(ctx, now);
    // «Тишина»: the caller's desk still syncs; the AI revisor and the site re-checks wait
    if (isSilent(ctx)) return;
    if (busy || now.getTime() - lastTry < 4 * 60_000) return;
    const svc = frontofficeService(ctx);
    const m = svc.pendingMarket();
    // while the assistant waits out its limit, the time goes to the site re-checks instead
    if (!m || !svc.hasEngine() || now.getTime() < ai.until) {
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
      .then(() => {
        ai.fails = 0;
        ai.until = 0;
        ctx.health.ok('frontoffice.ai', 'ревизор ИИ (фронт-офис)');
      })
      .catch((error: unknown) => {
        const text = String(error instanceof Error ? error.message : error).slice(0, 240);
        // the limit: 15 min, 30, 1 h … up to 6 h before the next try; another failure (network) waits the old 4 minutes
        if (text.startsWith(BUSY_TEXT)) {
          ai.fails += 1;
          const wait = nextAskIn(ai.fails);
          ai.until = now.getTime() + wait;
          const at = new Date(ai.until).toTimeString().slice(0, 5);
          // «limit 0»: the key has no such quota at all (a free key and a search-grounded model) — waiting will not help
          const none = /limit 0\b/.test(text);
          ctx.health.fail('frontoffice.ai', 'ревизор ИИ (фронт-офис)', {
            error: text,
            hint: none ? 'у ключа Gemini нет квоты на ответы с поиском Google (limit 0): нужен ключ с этой квотой или другая модель — ожидание не поможет' : `лимит ассистента: следующая попытка в ${at}, ничего не теряется`,
            after: Math.round(wait / 60_000),
          });
        } else {
          ctx.health.fail('frontoffice.ai', 'ревизор ИИ (фронт-офис)', { error: text, hint: 'повторю сам через несколько минут', after: 5 });
        }
      })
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
