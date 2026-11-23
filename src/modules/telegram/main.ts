import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { sendsOutside } from '@main/core/team';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { telegramContract, type TelegramState } from './contract';
import { TelegramService } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const telegramService = perContext((ctx: AppContext) => new TelegramService(ctx));

/** the last code shown, kept in memory only for the screen (the store has its digest) */
let shown: TelegramState['pairing'] = null;

function stateOf(ctx: AppContext): TelegramState {
  const svc = telegramService(ctx);
  const bot = svc.meta('bot');
  const pairing = shown && Date.parse(shown.until) > ctx.clock.now().getTime() && !svc.owner() ? shown : null;
  return {
    configured: !!svc.token(),
    paired: !!svc.owner(),
    bot,
    polling: svc.state.polling,
    lastAt: svc.state.lastAt,
    lastError: svc.state.lastError,
    pairing,
  };
}

const untap = new WeakMap<AppContext, () => void>();
/** contexts whose line runs: the module's stop has no context of its own */
const live = new Set<AppContext>();

export default defineModule({
  id: 'telegram',
  migrations,
  start: (ctx) => {
    // only the main computer of a team talks to the bot: two pollers would take each other's messages
    if (!sendsOutside(ctx.team)) return;
    const svc = telegramService(ctx);
    const off = ctx.notifier.tap?.((n) => {
      svc.forward(n, ctx.clock.now());
    });
    if (off) untap.set(ctx, off);
    live.add(ctx);
    svc.ensurePolling();
  },
  stop: () => {
    for (const ctx of live) stopTelegram(ctx);
    live.clear();
  },
  tick: (ctx, now) => {
    if (!sendsOutside(ctx.team)) return;
    const svc = telegramService(ctx);
    // a token put in later starts the line without a restart; a token taken out ends it at the next poll
    live.add(ctx);
    svc.ensurePolling();
    if (!svc.owner() || svc.idleSeconds() < 600) return;
    void svc.cards(now).catch((error: unknown) => ctx.log.warn('telegram: cards failed', error));
  },
  ipc: (ctx) => {
    const svc = telegramService(ctx);
    return [
      implement(telegramContract, {
        state: () => stateOf(ctx),
        pairStart: () => {
          const { code, until } = svc.pairStart(ctx.clock.now());
          const bot = svc.meta('bot');
          shown = { code, until, link: bot ? `https://t.me/${bot}?start=${code}` : '' };
          svc.ensurePolling();
          return stateOf(ctx);
        },
        unpair: () => {
          svc.unpair();
          shown = null;
          return stateOf(ctx);
        },
        test: async () => {
          try {
            await svc.send('Проверка связи: REVERSE слышит этот чат.');
            return { ok: true, error: '' };
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        },
      }),
    ];
  },
});

export function stopTelegram(ctx: AppContext): void {
  telegramService(ctx).stop();
  untap.get(ctx)?.();
}
