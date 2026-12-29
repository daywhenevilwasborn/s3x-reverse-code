/**
 * The office's own rhythm: the pass of every minute and what it starts (the scout by the Cardinal's map, the stall guard,
 * the notice that the owner was away), and the few things done once at the start.
 */
import { ownerHour, toDayKey } from '@shared/dates';
import type { AppContext } from '@main/core/context';
import { isSilent } from '@main/core/silence';
import { sendsOutside } from '@main/core/team';
import { walWatch } from '@main/db/wal-watch';
import { snapshotAreas } from './cardinal/cardinal-map';
import { goalRunsPass } from './cardinal/goal-runs';
import { memorySleep } from './cardinal/memory-sleep';
import { painPass } from './cardinal/pain-steps';
import { questAutostartPass } from './cardinal/quest-autostart';
import { questGoalPass } from './cardinal/quest-goals';
import { repairPass } from './cardinal/repair-steps';
import { risingBarPass } from './cardinal/rising-bar';
import { judgeSeries, type SeriesRun } from './cardinal/stall';
import { archiveOf, CARDINAL_SCOUT_TITLE, SCOUT_SLUG, scoutPick, selfdevOn } from './cardinal/system-learning';
import { treePass } from './cardinal/tree-growth';
import { vaultCopyPass } from './cardinal/vault-copy';
import { nightPrep } from './mail/night-prep';
import { mailboxOfWriter } from './mail/outbox-types';
import { pictureAskPass } from './mail/picture-ask';
import { codeReviewTick } from './run/code-review';
import type { AgentsService } from './service';
import { agentRunner, agentsService, inboxService, outboxService, voiceService } from './services';
import { sharedListener } from './voice';

/** when this REVERSE started: an install of a repair counts as done once the app started after it */
const APP_STARTED_AT = Date.now();

/** Once at the start: the speech recogniser, two one-off repairs of older records, and a check of keys that never answered. */
export function warmUp(ctx: AppContext): void {
  ctx.log.info('agents: office ready');
  // the local speech recogniser is a child process: only the running app has one
  voiceService(ctx).listenWith(sharedListener(ctx.log));
  voiceService(ctx).warm();
  // the quality ledger learns once who answered in the two weeks before it existed: the dispatcher does not start blind
  try {
    agentsService(ctx).engineBook.ledger(1);
  } catch (error) {
    ctx.log.warn('agents: quality ledger backfill failed', error);
  }
  // a find in the archive is its address and title (archive.ts): the rows from before get the new key once
  try {
    const svc = agentsService(ctx);
    if (svc.meta('archive_fp') !== '2') {
      const n = archiveOf(ctx).refingerprint();
      svc.setMeta('archive_fp', '2');
      if (n) ctx.log.info(`agents: archive gave ${n} finds the new key`);
    }
  } catch (error) {
    ctx.log.warn('agents: archive refingerprint failed', error);
  }
  // engines with a key that never answered yet check themselves a little after the start
  const t = setTimeout(() => {
    const runner = agentRunner(ctx);
    const fresh = agentsService(ctx)
      .engineBook.engineRows()
      .filter((e) => e.enabled === 1 && e.ok_count === 0 && (e.fail_count === 0 || e.last_error.startsWith('проверка:') || e.base_url.includes('ID_АККАУНТА')) && runner.engines.hasKey(e.slot));
    void (async () => {
      for (const e of fresh) await runner.engines.probe(e.slot).catch(() => undefined);
    })();
  }, 20_000);
  t.unref?.();
}

/** Every minute: what the office does by itself. Each part has its own rhythm and its own failure. */
export function backgroundPass(ctx: AppContext, now: Date): void {
  const svc = agentsService(ctx);
  const silent = isSilent(ctx);
  try {
    presenceTick(ctx, svc, now);
  } catch (error) {
    ctx.log.warn('agents: away watch failed', error);
  }
  // the archive of S3X://SYSTEM lets expired finds go, once a day (archive.ts: raw and dropped 14 days, checked 90)
  if (!silent && lastArchiveBurn.get(ctx) !== toDayKey(now)) {
    lastArchiveBurn.set(ctx, toDayKey(now));
    try {
      const gone = archiveOf(ctx).burn();
      if (gone) ctx.log.info(`agents: archive let ${gone} expired finds go`);
    } catch (error) {
      ctx.log.warn('agents: archive burn failed', error);
    }
  }
  // the stall guard reads the office's own record every 15 minutes (cheap: one query)
  if (now.getTime() - (lastStallCheck.get(ctx) ?? 0) >= 15 * 60_000) {
    lastStallCheck.set(ctx, now.getTime());
    try {
      stallCheck(ctx, now);
      if (!silent && sendsOutside(ctx.team)) outboxService(ctx).shifts.watch();
      painPass(ctx, silent);
      // a quest whose goal is reached and held a day closes itself (cardinal/quest-goals.ts)
      questGoalPass(ctx, now);
      // a cheap office quest that waited a day is taken by the office itself (cardinal/quest-autostart.ts)
      questAutostartPass(ctx, now);
      // a goal whose conveyor broke or hung goes on (cardinal/goal-runs.ts)
      goalRunsPass(ctx, svc, now);
      // what the archive knows, as one note in the owner's vault, once a day (cardinal/vault-copy.ts)
      if (!silent) vaultCopyPass(ctx, now);
      // at night the agents' memory is sorted (cardinal/memory-sleep.ts)
      memorySleep(ctx, now);
      // the Repairer (cardinal/repair.ts): one repair at a time runs on in the background, the pass never waits for it
      void repairPass(ctx, silent, APP_STARTED_AT).catch((error: unknown) => ctx.log.warn('agents: repair pass failed', error));
      void nightPrep(ctx, now, silent).catch((error: unknown) => ctx.log.warn('agents: night prep failed', error));
      void pictureAskPass(ctx, now, silent).catch((error: unknown) => ctx.log.warn('agents: letters with a picture failed', error));
    } catch (error) {
      ctx.log.warn('agents: stall check failed', error);
    }
  }
  // the Eye's look at new commits of REVERSE (code-review.ts): git is read every 15 minutes, one review task at a time
  if (!silent && now.getTime() - (lastCodeReview.get(ctx) ?? 0) >= 15 * 60_000) {
    lastCodeReview.set(ctx, now.getTime());
    void codeReviewTick(ctx, svc).catch((error: unknown) => ctx.log.warn('agents: code review step failed', error));
  }
  // in the shared team only the main computer makes the daily tasks, sends mail and reads the replies:
  // two computers doing it would write every letter twice
  if (sendsOutside(ctx.team)) {
    // «Тишина»: no new routine tasks and no letter leaves; replies are still read
    if (!silent) svc.officeDay.dailyRoutines((mailbox) => outboxService(ctx).draftRoom(mailbox));
    if (!silent) {
      try {
        scoutRhythm(ctx, svc, now);
        mapSnapshot(ctx, now);
      } catch (error) {
        ctx.log.warn('agents: the scout rhythm failed', error);
      }
    }
    if (!silent) void outboxService(ctx)
      .tick()
      .then(() => ctx.health.ok('autosend', 'автоотправка писем (очередь)'))
      .catch((error: unknown) => {
        ctx.log.warn('agents: autosend failed', error);
        ctx.health.fail('autosend', 'автоотправка писем (очередь)', { error: String(error instanceof Error ? error.message : error).slice(0, 160), hint: 'письма стоят в очереди; подробности в desk.log', after: 3 });
      });
    void inboxService(ctx)
      .tick()
      .catch((error: unknown) => {
        ctx.log.warn('agents: reading replies failed', error);
        ctx.health.fail('inbox', 'чтение входящих', { error: String(error instanceof Error ? error.message : error).slice(0, 160), hint: 'ответы лидов могут не дойти; подробности в desk.log', after: 3 });
      });
  }
  if (svc.meta('autorun') !== '1' || silent) return;
  // up to a few tasks in a row: a conveyor then runs through at once instead of one stage per minute
  void (async () => {
    const runner = agentRunner(ctx);
    for (let i = 0; i < 6; i += 1) if ((await runner.runWave()) === 0) break;
  })().catch((error: unknown) => {
    ctx.log.warn('agents: autorun failed', error);
    ctx.health.fail('agents.autorun', 'автозапуск задач агентов', { error: String(error instanceof Error ? error.message : error).slice(0, 160), hint: 'подробности в desk.log; сообщи Глазу', after: 3 });
  });
}

/** How often the scout looks into the Cardinal's map, and in which hours of the owner's day. */
export const SCOUT_EVERY_HOURS = 3;
const SCOUT_HOURS: [number, number] = [8, 23];

/**
 * The scout by the Cardinal's map (cardinal-map.ts): every few hours of the owner's day, one task on the part of REVERSE
 * that lags most, while no scout task waits or works. «стоп саморазвитию» and the office's autorun hold it.
 */
export function scoutRhythm(ctx: AppContext, svc: ReturnType<typeof agentsService>, now: Date): number | null {
  if (svc.meta('autorun') !== '1' || !selfdevOn(svc)) return null;
  const h = ownerHour(now);
  if (h < SCOUT_HOURS[0] || h >= SCOUT_HOURS[1]) return null;
  const scout = ctx.db.prepare('SELECT id FROM agents WHERE slug = ?').get(SCOUT_SLUG) as { id: number } | undefined;
  if (!scout) return null;
  if (ctx.db.prepare("SELECT 1 FROM agent_tasks WHERE agent_id = ? AND status IN ('queued', 'running')").get(scout.id)) return null;
  const last = ctx.db.prepare('SELECT MAX(created_at) AS at FROM agent_tasks WHERE agent_id = ?').get(scout.id) as { at: string | null };
  if (last.at && now.getTime() - Date.parse(last.at) < SCOUT_EVERY_HOURS * 3_600_000) return null;
  const pick = scoutPick(ctx);
  return svc.createTask(scout.id, `${CARDINAL_SCOUT_TITLE}${pick.area.name}`, `Карта Кардинала: область «${pick.area.name}» (${pick.state.value}); направление: ${pick.direction}. Находки со ссылкой — в архив, их проверит сито.`, { kind: 'research', duty: true }).id;
}

/** The map's numbers are written once an hour (the latest of the day stays): the progress the map in «Среда» draws. */
const lastMapSnapshot = new WeakMap<AppContext, number>();
export function mapSnapshot(ctx: AppContext, now: Date): void {
  const last = lastMapSnapshot.get(ctx) ?? 0;
  if (now.getTime() - last < 3_600_000) return;
  lastMapSnapshot.set(ctx, now.getTime());
  snapshotAreas(ctx.db, now);
  // a part that held its bar for a week gets the next step of it (cardinal/rising-bar.ts)
  risingBarPass(ctx, now);
  // the tree: what dried up, what waited too long, and its count for the day (cardinal/tree-growth.ts)
  treePass(ctx, now);
  walWatch(ctx);
}

const lastStallCheck = new WeakMap<AppContext, number>();
const lastArchiveBurn = new WeakMap<AppContext, string>();
const lastCodeReview = new WeakMap<AppContext, number>();

/**
 * The stall guard across runs (stall.ts): a recurring job of the office whose last three runs did nothing becomes a broken
 * job in the pulse of background jobs (a toast, then every 12 hours), and says «снова работает» when it produces again.
 */
export function stallCheck(ctx: AppContext, now: Date): { stalls: number } {
  const since = new Date(now.getTime() - 14 * 86_400_000).toISOString();
  const runs = ctx.db
    .prepare(
      `SELECT t.id, a.slug AS agent, a.name AS agentName, t.title, t.status, substr(t.result, 1, 2000) AS result, t.updated_at AS updatedAt
       FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.updated_at >= ? AND t.status IN ('done', 'failed', 'waiting')`,
    )
    .all(since) as SeriesRun[];
  const { stalls, fine, live } = judgeSeries(runs, now);
  const svc = agentsService(ctx);
  for (const s of stalls) {
    // a writer whose mailbox cannot send from this computer is held by the balance on purpose: it is not run, so
    // its last runs never change and the old «stall» stood on the board for days (a mailbox whose password lives on another computer)
    const box = mailboxOfWriter(s.agent);
    if (box && !svc.officeDay.mailboxReady(box)) {
      if (ctx.health.broken().some((b) => b.job === s.job)) ctx.health.retire(s.job, 'автор стоит по балансу: его ящик не отправляет с этого компьютера');
      continue;
    }
    ctx.health.fail(s.job, `застой: ${s.label}`, {
      error: `${s.runs} раза подряд без толку: «${s.excerpt}»`,
      hint: 'открой задачу в Офисе: причина в её итоге; работа сама скажет «снова работает», когда даст результат',
    });
  }
  for (const job of fine) if (ctx.health.broken().some((b) => b.job === job)) ctx.health.ok(job, 'застой рутины');
  // a stall whose work is no longer run (nothing in three days, or its runs deleted) is history: it leaves the board
  const current = new Set([...live, ...stalls.map((s) => s.job)]);
  for (const b of ctx.health.broken()) if (b.job.startsWith('agents.stall.') && !current.has(b.job)) ctx.health.retire(b.job, 'этой работы больше нет: за три дня ни одного запуска');
  // an engine switched off is not broken any more: its old «ключ не принят» leaves the pulse (an engine that answered 402 for ten days)
  const off = new Set((ctx.db.prepare('SELECT slot FROM agent_engines WHERE enabled = 0').all() as { slot: number }[]).map((r) => `engine.${r.slot}`));
  for (const b of ctx.health.broken()) if (off.has(b.job)) ctx.health.retire(b.job, 'движок выключен');
  return { stalls: stalls.length };
}

/** away = no keyboard or mouse anywhere for 30 minutes; a report is worth it after two hours */
const IDLE_MARK_S = 30 * 60;
const AWAY_MS = 2 * 3_600_000;

/**
 * Notices that the owner was away and came back: the system idle time says when he left, a long gap between ticks
 * says the app or the computer was off. On his return after two hours or more the report starts at the moment he left
 * (until now it started at his last «понятно», which was), and one toast says the gist wherever he is in the app.
 */
export function presenceTick(ctx: AppContext, svc: AgentsService, now: Date): void {
  const t = now.getTime();
  const lastTick = Date.parse(svc.meta('away_tick') ?? '');
  if (!Number.isFinite(lastTick) || t - lastTick >= 5 * 60_000) svc.setMeta('away_tick', now.toISOString());
  // the app (or the computer) was off for a long time: that was an absence too
  if (Number.isFinite(lastTick) && t - lastTick >= AWAY_MS && !svc.meta('away_began')) svc.setMeta('away_began', new Date(lastTick).toISOString());
  const idle = ctx.platform.idleSeconds?.();
  const began = svc.meta('away_began') ?? '';
  if (idle !== undefined && idle >= IDLE_MARK_S) {
    if (!began) svc.setMeta('away_began', new Date(t - idle * 1000).toISOString());
    return;
  }
  if (!began || (idle !== undefined && idle > 60)) return;
  svc.setMeta('away_began', '');
  if (t - Date.parse(began) < AWAY_MS) return;
  svc.setMeta('last_seen', began);
  const report = svc.officeDay.away(ctx.health.broken());
  // a toast only for news: what already waited before he left (held letters, the Altar, a broken job) is on the card, not a signal
  if (!report || report.done + report.failed + report.sections.reduce((n, x) => n + x.fresh, 0) === 0) return;
  const gist = report.text.split('\n').slice(1, 5).map((l) => l.replace(/^[·\s–-]+/, '')).join(' · ');
  ctx.notifier.show({ title: 'Пока тебя не было', body: gist.slice(0, 240), kind: 'system', target: { screen: 'agents' } });
}
