import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { sendsOutside } from '@main/core/team';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { ru } from '@renderer/i18n/ru';
import { portfolioContract, type PortfolioSync } from './contract';
import { PortfolioService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const portfolioService = perContext((ctx: AppContext) => new PortfolioService(ctx));

/** how often the site is asked for new visits: a recruiter's visit is worth knowing within minutes, not hours */
const EVERY_MS = 5 * 60_000;

function syncState(ctx: AppContext): PortfolioSync {
  const s = portfolioService(ctx).state;
  return { configured: !!ctx.secrets.get('portfolio.secret'), lastAt: s.lastAt, lastError: s.lastError, took: s.took };
}

async function round(ctx: AppContext): Promise<PortfolioSync> {
  const svc = portfolioService(ctx);
  const secret = ctx.secrets.get('portfolio.secret');
  if (!secret || svc.state.busy) return syncState(ctx);
  svc.state.busy = true;
  svc.state.tried = ctx.clock.now().getTime();
  try {
    const r = await svc.pull(ctx.http, secret);
    svc.state.took += r.took;
    svc.state.lastAt = ctx.clock.now().toISOString();
    svc.state.lastError = '';
    ctx.health.ok('portfolio.visits', 'сайт с портфолио: посещения');
    for (const n of r.news.slice(0, 3)) ctx.notifier.show({ ...ru.toasts.portfolioVisit(n), kind: 'signals', tone: 'new', target: { screen: 'portfolio', id: n.id } });
    if (r.news.length > 3) ctx.notifier.show({ ...ru.toasts.portfolioMore(r.news.length - 3), kind: 'signals', target: { screen: 'portfolio' } });
  } catch (error) {
    svc.state.lastError = String(error instanceof Error ? error.message : error).slice(0, 200);
    ctx.health.fail('portfolio.visits', 'сайт с портфолио: посещения', { error: svc.state.lastError, hint: 'посещения ждут на Cloudflare до 30 дней, ничего не потеряно; повторю через 5 минут', after: 5 });
  } finally {
    svc.state.busy = false;
  }
  return syncState(ctx);
}

export default defineModule({
  id: 'portfolio',
  migrations,
  tick: (ctx, now) => {
    // only the main computer collects: the site forgets a note once it is taken
    if (!sendsOutside(ctx.team) || !ctx.secrets.get('portfolio.secret')) return;
    if (now.getTime() - portfolioService(ctx).state.tried >= EVERY_MS) void round(ctx);
  },
  ipc: (ctx) => {
    const svc = portfolioService(ctx);
    return [
      implement(portfolioContract, {
        board: () => svc.board(syncState(ctx)),
        sync: () => round(ctx),
        watchAdd: ({ name, note }) => ({ id: svc.watchAdd(name, note) }),
        watchRemove: ({ id }) => {
          svc.watchRemove(id);
          return { ok: true as const };
        },
        markMine: ({ id, mine }) => ({ changed: svc.markMine(id, mine) }),
        unmarkAll: () => ({ changed: svc.unmarkAll() }),
      }),
    ];
  },
});
