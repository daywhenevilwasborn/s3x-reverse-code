import type { DayKey } from '@shared/dates';
import type { Graph } from '@shared/graph';
import { defineContract, NoInput, query } from '@shared/ipc';
import type { ActivityEntry, DashboardCounter, DashboardMeter, DeadlineItem } from '@shared/types';

export interface DashboardSummary {
  today: DayKey;
  counters: DashboardCounter[];
  meters: DashboardMeter[];
  /** Overdue (up to 14 days back) and upcoming (14 days ahead) items from all modules. */
  deadlines: DeadlineItem[];
  activity: ActivityEntry[];
}

export const dashboardContract = defineContract('dashboard', {
  summary: query(NoInput).returns<DashboardSummary>(),
  /** The universe: projects, leads, tasks and signals with the threads between them. */
  graph: query(NoInput).returns<{ today: DayKey; graph: Graph }>(),
});
