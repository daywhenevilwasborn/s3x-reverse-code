import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { frontofficeContract } from './contract';
import { FrontOfficeService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const frontofficeService = perContext((ctx: AppContext) => new FrontOfficeService(ctx));

/** when the background asked the assistant last (a busy assistant is tried again every few minutes, not every tick) */
let lastTry = 0;
let busy = false;

export default defineModule({
  id: 'frontoffice',
  migrations,
  tick: (ctx, now) => {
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
        remove: ({ id }) => {
          svc.remove(id);
          return { ok: true as const };
        },
      }),
    ];
  },
});
