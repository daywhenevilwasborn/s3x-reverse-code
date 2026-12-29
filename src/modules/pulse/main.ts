import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { pulseContract } from './contract';
import { seedPulseDemo } from './demo';
import { PulseService } from './service';
import { isSilent } from '@main/core/silence';
import { agentsService } from '@modules/agents/api';
import { PULSE_AGENTS } from './office';
import { labAdmitted } from './lab';
import { edgeReport } from './analysis';
import { depthLive, depthMap, depthTiles, tradeReplay } from './depth';
import { aisSelfCheck, worldLive, worldTile } from './worldLive';
import { walletAdd, walletsBoard } from './wallets';
import type { PulseOffice } from './contract';
import { hasTable } from '@main/db/util';

function officeBoard(ctx: AppContext): PulseOffice {
  const lessons = (ctx.db.prepare('SELECT id, at, text, rule, active FROM pulse_lessons ORDER BY active DESC, at DESC LIMIT 60').all() as { id: number; at: string; text: string; rule: string | null; active: number }[]).map((l) => ({ ...l, active: l.active === 1 }));
  const byAgent = (
    ctx.db.prepare("SELECT opened_by AS by, COUNT(*) AS closed, SUM(CASE WHEN pnl_sol > 0 THEN 1 ELSE 0 END) AS wins, ROUND(SUM(pnl_sol), 4) AS pnlSol FROM pulse_paper_trades WHERE status = 'closed' GROUP BY opened_by").all() as { by: string; closed: number; wins: number; pnlSol: number }[]
  ).map((r) => {
    // a strategy that entered by itself is told by its name, not by its number in the lab
    const id = /^code:(.+)$/.exec(r.by)?.[1];
    const name = id && (ctx.db.prepare('SELECT name FROM pulse_lab WHERE id = ?').get(id) as { name: string } | undefined)?.name;
    return name ? { ...r, name } : r;
  });
  const tasks = hasTable(ctx.db, 'agent_tasks')
    ? (
        ctx.db
          .prepare(`SELECT t.id, a.name AS agent, t.title, t.status, t.updated_at AS updatedAt, substr(t.result, 1, 600) AS result FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE a.slug IN (${PULSE_AGENTS.map(() => '?').join(',')}) ORDER BY t.updated_at DESC LIMIT 12`)
          .all(...PULSE_AGENTS) as PulseOffice['tasks']
      )
    : [];
  return { lessons, edge1: edgeReport(ctx.db, 60), edge6: edgeReport(ctx.db, 360), byAgent, tasks };
}

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const pulseService = perContext((ctx: AppContext) => new PulseService(ctx));

/**
 * The Pulse department's rhythm, when the office runs by itself (its autorun on, «Тишина» off): the news three times a
 * day, the scout in the morning, the trader every three hours (the market never sleeps), the reviewer in the evening.
 * A role whose previous task still waits is not given another. A role whose answer the code already knows is not called
 * at all (`hold`): the reason is written down once a day for the morning summary instead.
 */
const RHYTHM: {
  slug: (typeof PULSE_AGENTS)[number];
  title: string;
  brief: string;
  due: (now: Date, last: Date | null, ctx?: AppContext) => boolean;
  hold?: (ctx: AppContext) => string | null;
}[] = [
  {
    slug: 'pulse-news',
    title: 'Пульс: что двигает рынок',
    brief: 'Новости и цифры рынка из «Пульса»: что двигает рынок, Solana и мемкоины, настроение.',
    due: (now, last) => [8, 14, 20].some((h) => now.getHours() >= h && (!last || last < at(now, h))),
  },
  { slug: 'pulse-scout', title: 'Пульс: чистые монеты суток', brief: 'Лучшие по чек-листу за сутки и что стало со вчерашними выборами.', due: (now, last) => now.getHours() >= 9 && (!last || last < at(now, 9)) },
  {
    slug: 'pulse-trader',
    title: 'Пульс: демо-входы',
    brief: 'Кандидаты, уроки и счёт — решить демо-входы (виртуальные SOL).',
    due: (now, last) => !last || now.getTime() - last.getTime() >= 3_600_000,
    // with no strategy admitted the trader may not enter, and its recipe tells it so; every hour of
    // that was a call to Claude answering «не вхожу» — half of all Claude calls of REVERSE in a week. The code looks every
    // hour and calls the trader as soon as the lab admits a strategy.
    hold: (ctx) =>
      labAdmitted(ctx.db).length ? null : 'Трейдера Пульса не зову: ни одна стратегия не допущена к демо-счёту, входить не под чем (код смотрит каждый час и позовёт после допуска; раньше это был вызов Claude каждый час)',
  },
  {
    slug: 'pulse-reviewer',
    title: 'Пульс: разбор сделок и уроки',
    brief: 'Закрытые демо-сделки и история правил — уроки для Трейдера.',
    // every evening, and as soon as a few trades closed since the last review (learning should not wait a day)
    due: (now, last, ctx) =>
      (now.getHours() >= 21 && (!last || last < at(now, 21))) ||
      (!!ctx && (!last || now.getTime() - last.getTime() >= 2 * 3_600_000) && closedSince(ctx, last) >= 3),
  },
];
function closedSince(ctx: AppContext, last: Date | null): number {
  const r = ctx.db.prepare("SELECT COUNT(*) AS n FROM pulse_paper_trades WHERE status = 'closed' AND closed_at > ?").get((last ?? new Date(0)).toISOString()) as { n: number };
  return r.n;
}
function at(now: Date, hour: number): Date {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  return d;
}

export function scheduleOffice(ctx: AppContext, now: Date): number {
  if (!ctx.modules.some((m) => m.id === 'agents') || isSilent(ctx)) return 0;
  const office = agentsService(ctx);
  if (office.meta('autorun') !== '1') return 0;
  let made = 0;
  for (const r of RHYTHM) {
    const key = `pulse.office.${r.slug}`;
    const lastIso = ctx.state.get(key);
    if (!r.due(now, lastIso ? new Date(lastIso) : null, ctx)) continue;
    const agent = ctx.db.prepare('SELECT id FROM agents WHERE slug = ?').get(r.slug) as { id: number } | undefined;
    if (!agent) continue;
    const pending = ctx.db.prepare("SELECT 1 FROM agent_tasks WHERE agent_id = ? AND status IN ('queued', 'running', 'waiting')").get(agent.id);
    ctx.state.set(key, now.toISOString());
    if (pending) continue;
    const held = r.hold?.(ctx);
    if (held) {
      // once a day is enough for the summary to know; every hour would push the other decisions out of the journal
      const since = new Date(now.getTime() - 20 * 3_600_000).toISOString();
      if (!ctx.db.prepare("SELECT 1 FROM agent_decisions WHERE source = 'routine' AND kind = 'skip' AND agent_id = ? AND reason = ? AND at >= ?").get(agent.id, held, since))
        office.ownerDesk.decide('routine', 'skip', agent.id, null, held);
      continue;
    }
    // marked as the rhythm's: the office does not offer to «make a routine» of what a schedule already runs
    office.createTask(agent.id, r.title, r.brief, { origin: 'rhythm:pulse', duty: true });
    made++;
  }
  return made;
}

/**
 * Pulse: the memecoin market on Solana, collected around the clock from public sources, for research
 * and a paper account. Nothing here holds a wallet or sends a transaction.
 */
export default defineModule({
  id: 'pulse',
  migrations,
  ipc: (ctx) => {
    const svc = pulseService(ctx);
    return [
      implement(pulseContract, {
        board: () => svc.board(),
        token: ({ id }) => ({ token: svc.token(id), history: svc.history(id) }),
        collect: async () => {
          await svc.collectAll();
          return { ok: true as const };
        },
        check: ({ id }) => svc.checkOne(id),
        track: ({ id, on }) => svc.track(id, on),
        setRunning: ({ on }) => ({ running: svc.setRunning(on) }),
        office: () => officeBoard(ctx),
        setLesson: ({ id, active }) => {
          ctx.db.prepare('UPDATE pulse_lessons SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
          return { ok: true as const };
        },
        paper: () => svc.paper.board(),
        paperBuy: (input) => svc.paper.buy({ ...input, by: 'owner' }),
        paperSell: ({ id, reason }) => svc.paper.sell(id, reason),
        paperMark: ({ id }) => svc.paper.mark(id),
        paperReset: ({ startSol }) => svc.paper.reset(startSol),
        replay: () => svc.stories.board(),
        replayRun: () => svc.stories.runBacktest(),
        lab: ({ q, status, family }) => svc.lab(q, status, family),
        world: () => svc.world(),
        crypto: () => svc.crypto(),
        cryptoDemo: () => svc.cryptoDemo(),
        cryptoTrade: ({ id }) => tradeReplay(ctx.db, id),
        depthTiles: () => depthTiles(ctx.db),
        depthMap: ({ pair, hours }) => depthMap(ctx, pair, hours),
        depthLive: ({ pair }) => depthLive(ctx, pair),
        wallets: () => walletsBoard(ctx),
        walletAdd: ({ address, label }) => walletAdd(ctx, address, label),
        walletSet: ({ address, status }) => {
          ctx.db.prepare("UPDATE pulse_wallets SET status = ?, why = ? WHERE address = ?").run(status, status === 'paused' ? 'поставлен на паузу вручную' : 'снова под наблюдением', address);
          return walletsBoard(ctx);
        },
        walletRemove: ({ address }) => {
          ctx.db.prepare('DELETE FROM pulse_wallets WHERE address = ?').run(address);
          return walletsBoard(ctx);
        },
        heliusKey: ({ key }) => {
          if (key) ctx.secrets.set('pulse.helius', key);
          else ctx.secrets.clear('pulse.helius');
          return { set: Boolean(key) };
        },
        worldTile: ({ src, z, x, y }) => worldTile(ctx, src, z, x, y),
        worldLive: ({ since }) => worldLive(ctx, since ?? 0),
        worldAisKey: ({ key }) => {
          if (key) ctx.secrets.set('pulse.aisstream', key);
          else ctx.secrets.clear('pulse.aisstream');
          return { set: Boolean(key) };
        },
      }),
    ];
  },
  seedDemo: (ctx) => {
    seedPulseDemo(ctx);
  },
  // the aisstream key checks itself a little after the start
  start: (ctx) => {
    const t = setTimeout(() => aisSelfCheck(ctx), 30_000);
    t.unref?.();
  },
  // the collector: every source on its own pace (sources.ts), called once a minute by the scheduler
  tick: (ctx, now) => {
    try {
      scheduleOffice(ctx, now);
    } catch (error) {
      ctx.log.warn('pulse: office rhythm failed', error);
    }
    void pulseService(ctx)
      .tick(now)
      .catch((error: unknown) => ctx.log.warn('pulse: tick failed', error));
  },
});
