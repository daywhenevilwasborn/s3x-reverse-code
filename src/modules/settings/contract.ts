import { z } from 'zod';
import { command, defineContract, mutation, NoInput, query } from '@shared/ipc';
import { SECRET_KEYS, type SecretStatus } from '@shared/secrets';
import { SETTINGS_SECTIONS, type Settings } from '@shared/settings';
import type { ThemeOverrides } from '@shared/theme';
import type { AppInfo } from '@shared/types';
import type { LinkStatus } from '@shared/link-guard';

export interface AboutInfo extends AppInfo {
  modules: string[];
  schema: Record<string, number>;
  dbFile: string;
  logFile: string;
  autostartSupported: boolean;
}

export interface DataFolderInfo {
  path: string;
  defaultPath: string;
  custom: boolean;
}

export const settingsContract = defineContract('settings', {
  get: query(NoInput).returns<Settings>(),
  /** Deep-merges `patch` into one section; the merged section is validated as a whole. */
  update: mutation(z.object({ section: z.enum(SETTINGS_SECTIONS), patch: z.record(z.string(), z.unknown()) })).returns<Settings>(),

  /** Only "set / not set" ever leaves the main process. */
  secrets: query(NoInput).returns<{ status: SecretStatus; available: boolean }>(),
  setSecret: mutation(z.object({ key: z.enum(SECRET_KEYS), value: z.string().max(5000) })).returns<SecretStatus>(),
  clearSecret: mutation(z.object({ key: z.enum(SECRET_KEYS) })).returns<SecretStatus>(),

  theme: query(NoInput).returns<ThemeOverrides>(),
  saveTheme: mutation(z.object({ tokens: z.record(z.string().max(40), z.string().max(40)) })).returns<ThemeOverrides>(),
  resetTheme: mutation(NoInput).returns<ThemeOverrides>(),

  exportBackup: command(NoInput).returns<{ path: string; bytes: number } | null>(),
  /** Validates and stages a backup; it replaces the data after a restart. */
  importBackup: command(NoInput).returns<{ staged: true; createdAt: string } | null>(),

  demoStatus: query(NoInput).returns<{ loaded: boolean; records: number }>(),
  loadDemo: mutation(NoInput).returns<{ inserted: number }>(),
  removeDemo: mutation(NoInput).returns<{ removed: number }>(),

  dataFolder: query(NoInput).returns<DataFolderInfo>(),
  openDataFolder: command(NoInput).returns<void>(),
  changeDataFolder: command(NoInput).returns<{ path: string; copied: boolean } | null>(),
  resetDataFolder: command(NoInput).returns<void>(),

  about: query(NoInput).returns<AboutInfo>(),
  relaunch: command(NoInput).returns<void>(),
  /** The debugging port guard: open or not, who is connected, the last events (null = no guard in this build). */
  linkStatus: query(NoInput).returns<LinkStatus | null>(),
  /** Trust (or stop trusting) a program by its .exe path: it connects without an alarm. */
  linkTrust: mutation(z.object({ path: z.string().min(1).max(500), trust: z.boolean() })).returns<string[]>(),
  /** Turns the link off and restarts the app without the port. */
  linkCloseNow: command(NoInput).returns<void>(),
});
