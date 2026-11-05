import { z } from 'zod';
import { SIGNAL_SOURCES } from '@shared/domain';
import { urlHostPreview } from '@shared/text';
import { ru } from '@renderer/i18n/ru';
import { defineAction } from '@main/core/actions';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { defineTool } from '@main/system/tool-types';
import { signalsContract, type SignalsStatus } from './contract';
import { seedSignalsDemo } from './demo';
import { parseFeedPayload } from './inbound';
import { fetchFeed, WebhookListener, type ListenerStatus } from './net';
import { SignalLogService } from './log-service';
import { SignalsService } from './service';
import { MODEL_SIGN, nextModel, nextNumber, SIGNAL_PLATFORMS, threadOf, type LogEntryLike } from '@shared/signal-log';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const signalsService = perContext((ctx: AppContext) => new SignalsService(ctx));
export const signalLogService = perContext((ctx: AppContext) => new SignalLogService(ctx));

/** One poll of the inbound feed: fetch, validate, de-duplicate, store, notify. */
export async function pollFeedOnce(ctx: AppContext): Promise<{ received: number; error: string | null }> {
  const svc = signalsService(ctx);
  const url = ctx.secrets.get('feeds.pollUrl');
  if (!url) return { received: 0, error: 'feed URL is not set' };
  const now = nowIso(ctx.clock);
  const fail = (error: string) => {
    if (svc.feedState().lastError !== error) ctx.activity.add('signals', 'feed.error', { message: error });
    svc.setFeedState({ lastPollAt: now, lastError: error, lastReceived: 0 });
    return { received: 0, error };
  };
  const result = await fetchFeed(ctx.http, url, ctx.secrets.get('feeds.pollToken'));
  if (!result.ok) return fail(result.error);
  const batch = parseFeedPayload(result.payload, now);
  if (batch.error) return fail(batch.error);
  const stored = svc.ingest('feed', batch.events);
  svc.setFeedState({ lastPollAt: now, lastError: batch.rejected > 0 ? `rejected events: ${batch.rejected}` : null, lastReceived: stored.length });
  return { received: stored.length, error: null };
}

/** Background part (app runtime only): feed timer and the 127.0.0.1 webhook listener. */
class SignalsRuntime {
  private timer: NodeJS.Timeout | null = null;
  private firstPoll: NodeJS.Timeout | null = null;
  private readonly listener: WebhookListener;
  private readonly unsubscribe: (() => void)[] = [];

  constructor(private readonly ctx: AppContext) {
    this.listener = new WebhookListener((events) => signalsService(ctx).ingest('webhook', events), () => ctx.secrets.get('webhook.secret'), ctx.log);
  }

  start(): void {
    this.applyFeed();
    void this.applyWebhook();
    this.unsubscribe.push(
      this.ctx.events.on('settings:changed', ({ section }) => {
        if (section !== 'feeds') return;
        this.applyFeed();
        void this.applyWebhook();
      }),
      this.ctx.events.on('secrets:changed', ({ key }) => {
        if (key === 'feeds.pollUrl' || key === 'feeds.pollToken') this.applyFeed();
        if (key === 'webhook.secret') void this.applyWebhook();
      }),
    );
  }

  private applyFeed(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.firstPoll) clearTimeout(this.firstPoll);
    this.timer = null;
    this.firstPoll = null;
    const feeds = this.ctx.settings.section('feeds');
    if (!feeds.pollEnabled || !this.ctx.secrets.status()['feeds.pollUrl']) return;
    const poll = () =>
      void pollFeedOnce(this.ctx)
        .then((r) =>
          r.error
            ? this.ctx.health.fail('feeds.poll', 'лента сигналов (опрос)', { error: r.error.slice(0, 160), hint: 'проверь адрес и токен ленты: Настройки → секреты', after: 3 })
            : this.ctx.health.ok('feeds.poll', 'лента сигналов (опрос)'),
        )
        .catch((error: unknown) => {
          this.ctx.log.warn('feed poll failed', error);
          this.ctx.health.fail('feeds.poll', 'лента сигналов (опрос)', { error: String(error instanceof Error ? error.message : error).slice(0, 160), hint: 'проверь адрес ленты: Настройки → секреты', after: 3 });
        });
    this.firstPoll = setTimeout(poll, 10_000);
    this.timer = setInterval(poll, feeds.pollIntervalMin * 60_000);
  }

  private async applyWebhook(): Promise<void> {
    const feeds = this.ctx.settings.section('feeds');
    if (feeds.webhookEnabled && this.ctx.secrets.status()['webhook.secret']) await this.listener.start(feeds.webhookPort);
    else await this.listener.stop();
    this.ctx.events.emit({ type: 'data:changed', namespace: 'signals' });
  }

  listenerStatus(): ListenerStatus {
    return this.listener.status();
  }

  async stop(): Promise<void> {
    for (const off of this.unsubscribe.splice(0)) off();
    if (this.timer) clearInterval(this.timer);
    if (this.firstPoll) clearTimeout(this.firstPoll);
    await this.listener.stop();
  }
}

let runtime: SignalsRuntime | null = null;

export default defineModule({
  id: 'signals',
  migrations,

  ipc: (ctx) => {
    const svc = signalsService(ctx);
    const log = signalLogService(ctx);
    const changed = () => ctx.events.emit({ type: 'data:changed', namespace: 'signals' });
    return [
      implement(signalsContract, {
        list: (filter) => svc.list(filter),
        markRead: (input) => svc.markRead('all' in input ? 'all' : input.ids),
        remove: ({ id }) => svc.remove(id),
        clearRead: () => svc.clearRead(),
        status: (): SignalsStatus => {
          const feeds = ctx.settings.section('feeds');
          const secrets = ctx.secrets.status();
          const listener = runtime?.listenerStatus() ?? { listening: false, port: null, error: null };
          return {
            feed: { enabled: feeds.pollEnabled, intervalMin: feeds.pollIntervalMin, origin: feeds.pollOrigin, urlSet: secrets['feeds.pollUrl'], tokenSet: secrets['feeds.pollToken'], ...svc.feedState() },
            webhook: { enabled: feeds.webhookEnabled, port: feeds.webhookPort, secretSet: secrets['webhook.secret'], listening: listener.listening, error: listener.error },
            discord: { webhookSet: secrets['discord.webhookUrl'] },
            unread: svc.unreadCount(),
          };
        },
        logList: () => log.list(),
        logSuggest: ({ platform, thread }) => log.suggest(platform, thread),
        logLint: (input) => log.lintFor(input),
        logCreate: (input) => {
          const entry = log.create(input);
          changed();
          return entry;
        },
        logUpdate: ({ id, patch }) => {
          const entry = log.update(id, patch);
          changed();
          return entry;
        },
        logRemove: ({ id }) => {
          log.remove(id);
          changed();
        },
        logPickPhoto: async () => {
          const [file] = await ctx.platform.pickOpenFiles({ title: ru.signalLog.pickPhoto, filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }] });
          return file ?? null;
        },
        pollNow: () => pollFeedOnce(ctx),
        queueDiscord: ({ content }) => ctx.actions.propose({ kind: 'discord.post', payload: { content }, source: 'user' }),
      }),
    ];
  },

  actionKinds: (ctx) => [
    defineAction({
      kind: 'signal.draft',
      module: 'signals',
      outbound: false,
      assistant: true,
      schema: z.object({ platform: z.enum(SIGNAL_PLATFORMS).default('telegram'), text: z.string().trim().min(1).max(2000), thread: z.string().trim().max(60).default('') }),
      describe: (p) => ru.actionKinds.signalDraft(p.platform, p.text),
      execute: (p) => ru.signalsMain.drafted(signalLogService(ctx).create({ ...p, status: 'draft' }).number),
      autonomy: {
        level: 1,
        run: (p) => {
          const entry = signalLogService(ctx).create({ ...p, status: 'draft' });
          return { message: ru.signalsMain.drafted(entry.number), undo: { id: entry.id } };
        },
        undo: (data) => {
          const { id } = data as { id: number };
          signalLogService(ctx).remove(id);
          return ru.signalsMain.draftRemoved;
        },
      },
    }),
    defineAction({
      kind: 'discord.post',
      module: 'signals',
      outbound: true,
      assistant: true,
      schema: z.object({ content: z.string().trim().min(1).max(2000) }),
      describe: (p) => ru.actionKinds.discordPost(p.content),
      execute: async (p) => {
        const url = ctx.secrets.get('discord.webhookUrl');
        if (!url) throw new Error(ru.signalsMain.discordNotConfigured);
        const response = await ctx.http(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          // no @everyone / role pings, whatever the text says
          body: JSON.stringify({ content: p.content, allowed_mentions: { parse: [] } }),
          signal: AbortSignal.timeout(15_000),
          redirect: 'error',
        });
        if (!response.ok) throw new Error(`Discord: HTTP ${response.status}`);
        return ru.signalsMain.discordSent(response.status);
      },
    }),
  ],

  tools: () => [
    defineTool({
      name: 'list_signals',
      recordType: 'signal',
      description: 'Received signals (events from the site feed, the local webhook and the app). Optional unread_only and source filter.',
      args: z.object({
        unread_only: z.boolean().default(false),
        source: z.enum(SIGNAL_SOURCES).optional(),
        limit: z.number().int().min(1).max(50).default(15),
      }),
      run: (args, t) => {
        const where: string[] = [];
        const params: unknown[] = [];
        if (args.unread_only) where.push('read = 0');
        if (args.source) {
          where.push('source = ?');
          params.push(args.source);
        }
        return t.db.all(
          `SELECT id, source, type, title, substr(body, 1, 200) AS body, url, ts, read FROM signals
           ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY received_at DESC LIMIT ?`,
          [...params, args.limit],
        );
      },
    }),
    defineTool({
      name: 'list_signal_log',
      recordType: 'signal',
      description: 'The numbered signal log (platform, model, sign, status) with the model that should come next. Texts are the owner\'s own.',
      args: z.object({ limit: z.number().int().min(1).max(30).default(10) }),
      run: (args, t) => {
        const all = t.db.all('SELECT number, platform, thread, model, sign FROM signal_log ORDER BY number DESC') as LogEntryLike[];
        const model = nextModel(all, threadOf({ platform: 'telegram', thread: '' }));
        return {
          next: { number: nextNumber(all), model, sign: MODEL_SIGN[model] },
          entries: t.db.all('SELECT id, number, platform, model, sign, substr(text, 1, 160) AS text, status FROM signal_log ORDER BY number DESC LIMIT ?', [args.limit]),
        };
      },
    }),
  ],

  counters: (ctx) => {
    const unread = signalsService(ctx).unreadCount();
    return [{ id: 'signals.unread', module: 'signals', value: unread, tone: unread > 0 ? 'warn' : 'default', target: { screen: 'signals', tab: 'inbox' } }];
  },

  init: (ctx) => {
    // keep the displayed origin in sync with the (secret) feed URL
    const sync = () => {
      const url = ctx.secrets.get('feeds.pollUrl');
      const origin = url ? urlHostPreview(url) : '';
      if (ctx.settings.section('feeds').pollOrigin !== origin) ctx.settings.update('feeds', { pollOrigin: origin });
    };
    ctx.events.on('secrets:changed', ({ key }) => {
      if (key === 'feeds.pollUrl') sync();
    });
  },

  start: (ctx) => {
    runtime = new SignalsRuntime(ctx);
    runtime.start();
  },

  stop: async () => {
    await runtime?.stop();
    runtime = null;
  },

  seedDemo: (ctx) => seedSignalsDemo(ctx),
});
