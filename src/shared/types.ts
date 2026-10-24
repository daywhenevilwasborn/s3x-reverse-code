import type { DayKey } from './dates';
import type { LeadChannel } from './domain';

/** Where the renderer should navigate (toast click, dashboard tile, search hit). */
export interface NavTarget {
  screen: string;
  id?: number;
  tab?: string;
}

export interface DashboardCounter {
  id: string;
  module: string;
  value: number;
  /** Optional second number shown under the main one (e.g. "3 today"). */
  secondary?: number;
  tone: 'default' | 'warn' | 'ok';
  target?: NavTarget;
}

/** A bar on the dashboard (e.g. messages sent today vs. the daily limit of a channel). */
export interface DashboardMeter {
  id: string;
  module: string;
  /** Label key, translated by the UI per module (e.g. a lead channel). */
  label: string;
  value: number;
  max: number;
}

export interface DeadlineItem {
  module: string;
  kind: 'project' | 'task' | 'content' | 'followup';
  id: number;
  title: string;
  due: DayKey;
  time: string | null;
  target: NavTarget;
}

export interface SearchHit {
  module: string;
  kind: string;
  id: number;
  title: string;
  subtitle: string;
  target: NavTarget;
}

export interface ActivityEntry {
  id: number;
  at: string;
  module: string;
  kind: string;
  params: Record<string, string | number | boolean | null>;
  refId: number | null;
}

export const ACTION_SOURCES = ['user', 'assistant', 'system'] as const;
export type ActionSource = (typeof ACTION_SOURCES)[number];

export const ACTION_STATUSES = ['pending', 'executing', 'done', 'failed', 'rejected'] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export interface PendingActionDto {
  id: number;
  kind: string;
  module: string;
  title: string;
  preview: string;
  payload: unknown;
  outbound: boolean;
  source: ActionSource;
  status: ActionStatus;
  note: string;
  createdAt: string;
  decidedAt: string | null;
  executedAt: string | null;
  result: string | null;
  error: string | null;
}

export interface JournalEntryDto {
  id: number;
  at: string;
  actionId: number | null;
  kind: string;
  module: string;
  title: string;
  message: string;
  /** autonomy level the Eye had when it did this */
  level: number;
  status: 'done' | 'undone' | 'failed';
  undoneAt: string | null;
}

export interface OutreachMeter {
  channel: LeadChannel;
  sent: number;
  limit: number;
}

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  arch: string;
  dataDir: string;
  isPackaged: boolean;
}
