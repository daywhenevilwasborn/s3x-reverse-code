import { backgroundJobs } from '@main/core/jobs';
import { dueIn, isPaused, started, wallSince } from '@main/core/site-pause';
import { z } from 'zod';
import { toDayKey } from '@shared/dates';
import { zDayKey, zId } from '@shared/schemas';
import { ru } from '@renderer/i18n/ru';
import { defineAction } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { likePattern } from '@main/db/util';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { defineTool } from '@main/system/tool-types';
import { BID_ANSWERS, BID_STATUSES, bidsContract, type BidAnswer, type BidPatch, type ClosedUndo } from './contract';
import { BidsService } from './service';
import { sentByUseme } from './useme-mail';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

const closedTimers = new Set<ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>>();

const LOOK_MS = 8 * 3_600_000;
const WALLED = 'Useme пускает только браузер';

export const bidsService = perContext((ctx: AppContext) => new BidsService(ctx));

/**
 * Three times a day: the orders of the offers that are still waiting (sixty pages, so a restart does not bring the next
 * look forward, and a site that refused us is not asked). An order the client closed becomes «отказ» on the second look
 * that sees it closed (see BidsService.checkClosed).
 */
export async function lookAtClosedOrders(ctx: AppContext): Promise<void> {
  const label = 'проверка закрытых заказов по офертам';
  if (isPaused(ctx, 'useme')) {
    // the orders feed knocks more often and meets the wall first, so this look never sees it itself: its old alarm goes here
    if (wallSince(ctx, 'useme')) ctx.health.retire('bids.closed', WALLED);
    return;
  }
  started(ctx, 'bids.closed');
  await bidsService(ctx)
    .checkClosed('background')
    .then((r) => {
      // Useme's browser check is a wall, not a broken job: the gigs feed says so once (see gigs/service.ts)
      if (r.walled) ctx.health.retire('bids.closed', WALLED);
      else if (r.suspicious) ctx.health.fail('bids.closed', label, { error: 'почти все заказы выглядят закрытыми сразу', hint: 'похоже, Useme поменял страницу заказа: ничего не отмечено, скажи Глазу', after: 1 });
      else if (r.stopped) ctx.health.fail('bids.closed', label, { error: 'Useme не пустил к страницам заказов', hint: 'повторит через восемь часов сам; если держится, сообщи Глазу', after: 3 });
      else ctx.health.ok('bids.closed', label);
      if (r.closed.length) {
        ctx.events.emit({ type: 'data:changed', namespace: 'bids' });
        ctx.notifier.show({ ...ru.toasts.bidsClosed(r.closed.map((c) => c.title)), kind: 'followUps', target: { screen: 'bids' } });
      }
    })
    .catch((error: unknown) => {
      ctx.log.warn('bids: closed-order check failed', error);
      ctx.health.fail('bids.closed', label, { error: String(error instanceof Error ? error.message : error).slice(0, 160), hint: 'повторит через восемь часов сам; если держится, сообщи Глазу', after: 2 });
    });
}

/** What the last letter of Useme was and what became of it; the text only when it was not understood (for the Eye). */
const LAST_MAIL = 'bids.mail.last';

/**
 * A letter of Useme that the owner's mailbox forwarded to one REVERSE reads: an order he made an offer for is closed.
 * The change goes the Eye's way (`bids.closed`): the journal keeps it with its undo, and at autonomy 0 it waits for a click.
 */
export function usemeMail(ctx: AppContext, mail: { from: string; subject: string; text: string; at: Date }): void {
  const r = bidsService(ctx).mailClosings({ subject: mail.subject, text: mail.text, on: sentByUseme(mail.from) ? toDayKey(mail.at) : null });
  const outcome = r === null ? 'other' : r.titles.length ? 'closed' : r.unknown.length ? 'unknown' : 'known';
  const sample = outcome === 'other' || outcome === 'unknown' ? mail.text.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/https?:\/\/\S+/g, '<link>').replace(/\s+/g, ' ').trim().slice(0, 1500) : '';
  ctx.state.set(LAST_MAIL, JSON.stringify({ at: mail.at.toISOString(), subject: mail.subject.slice(0, 200), outcome, sample }));
  ctx.log.info(`bids: a letter of Useme: ${outcome}`);
  if (!r) return;
  ctx.health.ok('bids.mail', 'письма Useme о закрытых заказах');
  if (r.titles.length) {
    const action = ctx.actions.propose({ kind: 'bids.closed', payload: { notices: r.notices, ids: r.ids }, source: 'assistant', note: 'письмо Useme' });
    if (action.status === 'done') ctx.notifier.show({ ...ru.toasts.bidsClosed(r.titles), kind: 'followUps', target: { screen: 'bids' } });
  }
  if (r.unknown.length) ctx.notifier.show({ ...ru.toasts.bidsMailUnknown(r.unknown[0]!), kind: 'followUps', target: { screen: 'bids' } });
}

export default defineModule({
  id: 'bids',
  migrations,

  ipc: (ctx) => {
    const svc = bidsService(ctx);
    return [
      implement(bidsContract, {
        list: ({ statuses }) => svc.list(statuses),
        summary: () => svc.summary(),
        outcomes: () => svc.outcomesWithInsights(),
        checkClosed: async () => {
          // the wall is known and Useme was asked today: no use knocking again, the screen offers the paste at once
          if (isPaused(ctx, 'useme') && wallSince(ctx, 'useme')) return { checked: 0, failed: 0, closed: [], pending: 0, stopped: false, walled: true, suspicious: false };
          const result = await svc.checkClosed('manual');
          if (result.closed.length) ctx.events.emit({ type: 'data:changed', namespace: 'bids' });
          return result;
        },
        closeByNotices: ({ pasted }) => {
          const result = svc.closeByNotices(pasted);
          if (result.closed.length) ctx.events.emit({ type: 'data:changed', namespace: 'bids' });
          return result;
        },
        reopen: ({ undo }) => {
          const back = svc.reopen(undo);
          if (back) ctx.events.emit({ type: 'data:changed', namespace: 'bids' });
          return back;
        },
        create: (input) => svc.create(input),
        update: ({ id, patch }) => svc.update(id, patch),
        remove: ({ id }) => svc.remove(id),
      }),
    ];
  },

  actionKinds: (ctx) => {
    const svc = bidsService(ctx);
    const changed = () => ctx.events.emit({ type: 'data:changed', namespace: 'bids' });
    const answer = (p: { id: number; answer: BidAnswer; why: string; on?: string | undefined; closed: boolean }) => {
      const b = svc.get(p.id);
      const undo = { id: b.id, answer: b.answer, answerWhy: b.answerWhy, repliedOn: b.repliedOn, status: b.status, followUpOn: b.followUpOn };
      svc.update(b.id, { answer: p.answer, answerWhy: p.why, repliedOn: p.answer ? (p.on ?? b.repliedOn ?? toDayKey(ctx.clock.now())) : null, ...(p.closed ? { status: 'lost' as const } : {}) });
      changed();
      return { undo, message: `${b.title}: ${ru.bids.answers[p.answer] ?? ''}${p.why ? ` — ${p.why}` : ''}` };
    };
    const sync = (p: { notices: string; ids: number[]; open: number[] }) => {
      const r = svc.closeByNotices(p.notices, p.ids);
      const opened = svc.stillOpen(p.open);
      if (r.closed.length || opened.length) changed();
      return { undo: { bids: r.undo, opened }, message: [ru.bids.noticesSaid(r), opened.length ? ru.bids.reopened(opened.length) : ''].filter(Boolean).join(' ') };
    };
    return [
      defineAction({
        kind: 'bids.answer',
        module: 'bids',
        outbound: false,
        assistant: true,
        schema: z.object({
          id: zId.describe('the offer (list_bids id)'),
          answer: z.enum(BID_ANSWERS).describe("question = the client asked something, sample = asked for a sample, refused = said no; '' takes the mark away"),
          why: z.string().trim().max(400).default('').describe("the client's reason or question in one line, in Russian"),
          on: zDayKey.optional().describe('the day of the answer (today when absent)'),
          closed: z.boolean().default(false).describe('true when the refusal is final: the offer becomes «отказ»'),
        }),
        describe: (p) => ({ title: ru.bids.answerTitle(p.id, ru.bids.answers[p.answer] ?? ''), preview: p.why }),
        execute: (p) => answer(p).message,
        autonomy: {
          level: 1,
          run: answer,
          undo: (data) => {
            const { id, ...before } = data as { id: number } & BidPatch;
            svc.update(id, before);
            changed();
            return ru.bids.answerBack;
          },
        },
      }),
      defineAction({
        kind: 'bids.closed',
        module: 'bids',
        outbound: false,
        assistant: true,
        schema: z.object({
          notices: z.string().max(200_000).default('').describe('text of Useme → Powiadomienia → Zlecenia i oferty: lines «Zlecenie <title> zostało zamknięte. YYYY-MM-DD»'),
          ids: z.array(zId).max(100).default([]).describe('offers (list_bids ids) whose order is closed, when no text names it: the client renamed it, or Useme sent no notice'),
          open: z.array(zId).max(100).default([]).describe('offers marked lost whose order Useme still lists as open («Wysłane oferty»): waiting again'),
        }),
        describe: (p) => ru.actionKinds.bidsClosed(p.notices, p.ids.length + p.open.length),
        execute: (p) => sync(p).message,
        autonomy: {
          level: 1,
          run: sync,
          undo: (data) => {
            const { bids, opened = [] } = data as { bids: ClosedUndo[]; opened?: ClosedUndo[] };
            const back = svc.reopen(bids);
            for (const o of opened) svc.update(o.id, { status: 'lost', notes: o.notes });
            changed();
            return ru.bids.reopened(back);
          },
        },
      }),
    ];
  },

  start: (ctx) => {
    bidsService(ctx).linkGigs();
    backgroundJobs.every({ id: 'bids.closed', label: 'Useme: закрытые заказы', firstMs: dueIn(ctx, 'bids.closed', LOOK_MS, 120_000), everyMs: LOOK_MS, run: () => lookAtClosedOrders(ctx) });
  },

  stop: () => {
    backgroundJobs.cancel('bids.closed');
    for (const t of closedTimers) {
      clearTimeout(t as ReturnType<typeof setTimeout>);
      clearInterval(t as ReturnType<typeof setInterval>);
    }
    closedTimers.clear();
  },

  counters: (ctx) => {
    const n = bidsService(ctx).silent().length;
    return [{ id: 'bids.silent', module: 'bids', value: n, tone: n > 0 ? 'warn' : 'default', target: { screen: 'bids' } }];
  },

  deadlines: (ctx, from, to) =>
    bidsService(ctx)
      .list(['sent'])
      .filter((b) => b.followUpOn !== null && b.followUpOn >= from && b.followUpOn <= to)
      .map((b) => ({ module: 'bids', kind: 'followup' as const, id: b.id, title: b.title, due: b.followUpOn!, time: null, target: { screen: 'bids', id: b.id } })),

  reminders: (ctx, now) => {
    if (now.getHours() < ctx.settings.section('notifications').digestHour) return [];
    const today = toDayKey(now);
    const silent = bidsService(ctx).silent(today);
    if (silent.length === 0) return [];
    return [{ key: `bids:silent:${today}`, category: 'followUps' as const, ...ru.toasts.bidsSilent(silent.length), target: { screen: 'bids' } }];
  },

  search: (ctx, query, limit) => {
    const rows = ctx.db
      .prepare("SELECT id, title, platform, status FROM bids WHERE lower(title) LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT ?")
      .all(likePattern(query), limit) as { id: number; title: string; platform: string; status: string }[];
    return rows.map((r) => ({ module: 'bids', kind: 'bid', id: r.id, title: r.title, subtitle: `${r.platform} · ${ru.bids.statuses[r.status] ?? r.status}`, target: { screen: 'bids', id: r.id } }));
  },

  tools: () => [
    defineTool({
      name: 'list_bids',
      recordType: 'bid',
      description: 'Offers sent on freelance platforms (Useme, Fiverr…): title, price, days, status (sent/chosen/won/lost/withdrawn), when sent. Optional status filter.',
      args: z.object({ status: z.enum([...BID_STATUSES, 'all']).default('all'), limit: z.number().int().min(1).max(30).default(15) }),
      run: (args, t) =>
        t.db.all(
          `SELECT id, platform, title, client, price, currency, days, sent_on, status, followup_on, answer, answer_why FROM bids ${args.status === 'all' ? '' : 'WHERE status = ?'} ORDER BY sent_on DESC LIMIT ?`,
          [...(args.status === 'all' ? [] : [args.status]), args.limit],
        ),
    }),
  ],
});
