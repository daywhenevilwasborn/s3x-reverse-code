import { addDays, toDayKey } from '@shared/dates';
import type { AppContext } from '@main/core/context';
import { implement } from '@main/ipc/router';
import { defineModule, type MainModule } from '@main/module-types';
import { dashboardContract, type DashboardSummary } from './contract';
import { readGraph } from './graph-service';

/** Collects one hook from every module; a failing module is logged and skipped. */
function collect<T>(ctx: AppContext, pick: (module: MainModule) => T[] | undefined): T[] {
  const out: T[] = [];
  for (const module of ctx.modules) {
    try {
      out.push(...(pick(module) ?? []));
    } catch (error) {
      ctx.log.warn(`dashboard: ${module.id} failed`, error);
    }
  }
  return out;
}

export function buildSummary(ctx: AppContext): DashboardSummary {
  const today = toDayKey(ctx.clock.now());
  const deadlines = collect(ctx, (m) => m.deadlines?.(ctx, addDays(today, -14), addDays(today, 14))).sort(
    (a, b) => a.due.localeCompare(b.due) || (a.time ?? '99:99').localeCompare(b.time ?? '99:99') || a.title.localeCompare(b.title),
  );
  return {
    today,
    counters: collect(ctx, (m) => m.counters?.(ctx, today)),
    meters: collect(ctx, (m) => m.meters?.(ctx, today)),
    deadlines: deadlines.slice(0, 60),
    activity: ctx.activity.list(40),
  };
}

/** "Сводка": aggregates counters, meters and deadlines contributed by the other modules. */
export default defineModule({
  id: 'dashboard',
  migrations: [],
  ipc: (ctx) => [implement(dashboardContract, { summary: () => buildSummary(ctx), graph: () => readGraph(ctx) })],
});
