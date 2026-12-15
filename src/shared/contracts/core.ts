import { z } from 'zod';
import { command, defineContract, mutation, NoInput, query } from '../ipc';
import { MECHANIC_IDS, type MechanicChanges } from '../mechanics';
import { zHttpUrl, zId } from '../schemas';
import { ACTION_STATUSES, type ActivityEntry, type AppInfo, type JournalEntryDto, type PendingActionDto, type SearchHit } from '../types';

/** Contracts served by the core (always on, not part of the module registry). */
export const appContract = defineContract('app', {
  info: query(NoInput).returns<AppInfo>(),
  /** Ids of the modules active in the main process (registry order). */
  modules: query(NoInput).returns<string[]>(),
  search: query(z.object({ q: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(50).prefault(20) })).returns<SearchHit[]>(),
});

export const WINDOW_MIN = { width: 1000, height: 640 } as const;
const zWindowBounds = z.object({
  x: z.number().int().min(-100_000).max(100_000),
  y: z.number().int().min(-100_000).max(100_000),
  width: z.number().int().min(WINDOW_MIN.width).max(100_000),
  height: z.number().int().min(WINDOW_MIN.height).max(100_000),
});
export type WindowBounds = z.infer<typeof zWindowBounds>;

export const windowContract = defineContract('window', {
  minimize: command(NoInput).returns<void>(),
  toggleMaximize: command(NoInput).returns<boolean>(),
  /** F11: the whole screen, no taskbar; returns whether it is on now. */
  toggleFullScreen: command(NoInput).returns<boolean>(),
  close: command(NoInput).returns<void>(),
  state: query(NoInput).returns<{ maximized: boolean }>(),
  /** The window's outer bounds in screen DIPs (the chrome-thin look resizes by its own visible edge). */
  bounds: query(NoInput).returns<WindowBounds | null>(),
  setBounds: command(zWindowBounds).returns<void>(),
  /** Lets clicks through the transparent margin round the chrome-thin panel to the desktop below. */
  passThrough: command(z.object({ through: z.boolean() })).returns<void>(),
});

export const shellContract = defineContract('shell', {
  /** Opens an http(s) link in the default browser (checked again in main). */
  openExternal: command(z.object({ url: zHttpUrl })).returns<void>(),
  copyText: command(z.object({ text: z.string().max(50_000) })).returns<void>(),
});

export const actionsContract = defineContract('actions', {
  list: query(
    z
      .object({
        statuses: z.array(z.enum(ACTION_STATUSES)).max(5).optional(),
        limit: z.number().int().min(1).max(500).prefault(100),
      })
      .prefault({}),
  ).returns<PendingActionDto[]>(),
  pendingCount: query(NoInput).returns<number>(),
  /** The only way to execute a queued action: an explicit click in the UI. */
  confirm: mutation(z.object({ id: zId })).returns<PendingActionDto>(),
  reject: mutation(z.object({ id: zId })).returns<PendingActionDto>(),
  clearFinished: mutation(NoInput).returns<number>(),
  /** What the Eye did on its own (reversible internal changes), newest first. */
  journal: query(z.object({ limit: z.number().int().min(1).max(500).prefault(100) }).prefault({})).returns<JournalEntryDto[]>(),
  /** Reverses one journal entry; reachable only from the Undo button. */
  undo: mutation(z.object({ id: zId })).returns<JournalEntryDto>(),
  /** The system's mechanics: each one's changes in force, undone, the last (Настройки → «Механики»). */
  mechanics: query(NoInput).returns<MechanicChanges[]>(),
  /** Undoes everything one mechanic changed that is still in force; reachable only from its «откатить всё» button. */
  undoMechanic: mutation(z.object({ id: z.enum(MECHANIC_IDS) })).returns<{ undone: number; failed: number }>(),
});

export const activityContract = defineContract('activity', {
  list: query(
    z
      .object({
        limit: z.number().int().min(1).max(200).prefault(50),
        beforeId: zId.optional(),
      })
      .prefault({}),
  ).returns<ActivityEntry[]>(),
});

/** Automatic updates of the installed app (electron-updater over the team's update feed). */
export interface UpdateStatus {
  status: 'off' | 'idle' | 'checking' | 'downloading' | 'ready' | 'error';
  /** the version that is being downloaded or is ready to install */
  version: string | null;
  percent: number;
  error: string | null;
  checkedAt: string | null;
}

/** The builder of updates on the main computer and the free R2 tier (see src/main/release-watch.ts). */
export interface ReleaseStatus {
  state: 'off' | 'idle' | 'building' | 'error';
  reason: string | null;
  /** the version being built right now */
  building: string | null;
  mainVersion: string | null;
  feedVersion: string | null;
  lastCheckAt: string | null;
  lastBuiltVersion: string | null;
  lastBuildAt: string | null;
  lastError: string | null;
  r2: { bytes: number; objects: number; checkedAt: string; freeBytes: number } | null;
  publishesThisMonth: number;
}

/** The shared team as this computer sees it. The database token is never sent to the screens, only whether it is set. */
export interface TeamStateDto {
  mode: 'solo' | 'shared';
  role: 'main' | 'member';
  member: string;
  url: string;
  tokenSet: boolean;
  /** the shared database is open right now */
  shared: boolean;
  problem: string | null;
  version: string;
  /** this app is older than the shared database allows */
  required: string | null;
  presence: { member: string; role: string; version: string; seenAt: string; online: boolean }[];
  latest: { version: string; summary: string } | null;
  update: UpdateStatus;
  /** the team.json differs from what is running: a restart applies it */
  restartNeeded: boolean;
  /** only on the main computer with release.env */
  release: ReleaseStatus | null;
}

export const teamContract = defineContract('team', {
  state: query(NoInput).returns<TeamStateDto>(),
  save: command(
    z.object({
      mode: z.enum(['solo', 'shared']),
      role: z.enum(['main', 'member']),
      member: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{0,24}$/),
      url: z.string().trim().max(300),
    }),
  ).returns<TeamStateDto>(),
  checkUpdate: command(NoInput).returns<void>(),
  installUpdate: command(NoInput).returns<void>(),
  restart: command(NoInput).returns<void>(),
});
