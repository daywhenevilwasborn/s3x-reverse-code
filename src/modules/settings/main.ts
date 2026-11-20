import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { toDayKey } from '@shared/dates';
import { DeskError } from '@shared/ipc';
import { ru } from '@renderer/i18n/ru';
import { createBackup, inspectBackup, stageRestore } from '@main/core/backup';
import type { AppContext } from '@main/core/context';
import { moveDataFolder, resetDataFolder } from '@main/core/data-folder';
import { perContext } from '@main/core/per-context';
import { ThemeStore } from '@main/core/theme-store';
import { schemaVersions } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { settingsContract } from './contract';

export const themeStore = perContext((ctx: AppContext) => new ThemeStore(ctx.paths.themeFile, ctx.events));

const MAX_BACKUP_BYTES = 512 * 1024 * 1024;

/** Runs every module's demo seed in one transaction (all or nothing). */
export function loadDemoData(ctx: AppContext): number {
  if (ctx.demo.isLoaded()) throw new DeskError('CONFLICT', 'demo data is already loaded');
  let inserted = 0;
  ctx.db.transaction(() => {
    for (const module of ctx.modules) {
      if (!module.seedDemo) continue;
      module.seedDemo(ctx);
    }
    inserted = ctx.demo.count();
    ctx.demo.markLoaded(true);
  })();
  ctx.activity.add('settings', 'demo.loaded', { count: inserted });
  for (const module of ctx.modules) ctx.events.emit({ type: 'data:changed', namespace: module.id });
  return inserted;
}

export function removeDemoData(ctx: AppContext): number {
  const removed = ctx.demo.removeAll();
  ctx.activity.add('settings', 'demo.removed', { count: removed });
  for (const module of ctx.modules) ctx.events.emit({ type: 'data:changed', namespace: module.id });
  return removed;
}

export default defineModule({
  id: 'settings',
  migrations: [],

  ipc: (ctx) => {
    const theme = themeStore(ctx);
    const knownSchema = () => Object.fromEntries(ctx.modules.map((m) => [m.id, m.migrations.length]));
    return [
      implement(settingsContract, {
        get: () => ctx.settings.get(),
        update: ({ section, patch }) => {
          const before = ctx.settings.section('app').autostart;
          ctx.settings.update(section, patch);
          const after = ctx.settings.section('app').autostart;
          if (section === 'app' && before !== after) ctx.platform.setAutostart(after);
          if (section === 'app') ctx.platform.setLink(ctx.settings.section('app').llivelLink);
          if (section === 'app') ctx.platform.setCamera?.(ctx.settings.section('app').camera);
          return ctx.settings.get();
        },

        secrets: () => ({ status: ctx.secrets.status(), available: ctx.secrets.available() }),
        setSecret: ({ key, value }) => {
          ctx.secrets.set(key, value);
          return ctx.secrets.status();
        },
        clearSecret: ({ key }) => {
          ctx.secrets.clear(key);
          return ctx.secrets.status();
        },

        theme: () => theme.get(),
        saveTheme: ({ tokens }) => theme.save(tokens),
        resetTheme: () => theme.reset(),

        exportBackup: async () => {
          const now = ctx.clock.now();
          const path = await ctx.platform.pickSaveFile({
            title: ru.settingsMain.exportTitle,
            defaultName: `s3x-reverse-backup-${toDayKey(now)}.zip`,
            filters: [{ name: 'ZIP', extensions: ['zip'] }],
          });
          if (!path) return null;
          const { bytes } = createBackup(ctx.db, ctx.paths, ctx.platform.appInfo().version, now);
          writeFileSync(path, bytes);
          ctx.activity.add('settings', 'backup.exported', {});
          return { path, bytes: bytes.length };
        },
        importBackup: async () => {
          const [file] = await ctx.platform.pickOpenFiles({ title: ru.settingsMain.importTitle, filters: [{ name: 'ZIP', extensions: ['zip'] }] });
          if (!file) return null;
          if (statSync(file).size > MAX_BACKUP_BYTES) throw new DeskError('VALIDATION', 'archive is too large');
          const backup = inspectBackup(new Uint8Array(readFileSync(file)), knownSchema());
          const confirmed = await ctx.platform.confirm({
            title: ru.settingsMain.restoreTitle,
            message: ru.settingsMain.restoreMessage(backup.manifest.createdAt),
            detail: ru.settingsMain.restoreDetail,
            confirmLabel: ru.settingsMain.restoreConfirm,
            cancelLabel: ru.common.cancel,
          });
          if (!confirmed) return null;
          stageRestore(ctx.paths, backup);
          ctx.activity.add('settings', 'backup.restored', {});
          return { staged: true as const, createdAt: backup.manifest.createdAt };
        },

        demoStatus: () => ({ loaded: ctx.demo.isLoaded(), records: ctx.demo.count() }),
        loadDemo: () => ({ inserted: loadDemoData(ctx) }),
        removeDemo: () => ({ removed: removeDemoData(ctx) }),

        dataFolder: () => ({ path: ctx.paths.dataDir, defaultPath: ctx.paths.userData, custom: ctx.paths.dataDir !== ctx.paths.userData }),
        openDataFolder: () => ctx.platform.openPath(ctx.paths.dataDir),
        changeDataFolder: async () => {
          const folder = await ctx.platform.pickFolder({ title: ru.settingsMain.folderTitle });
          if (!folder) return null;
          const confirmed = await ctx.platform.confirm({
            title: ru.settingsMain.folderTitle,
            message: ru.settingsMain.folderMessage(folder),
            detail: ru.settingsMain.folderDetail,
            confirmLabel: ru.settingsMain.folderConfirm,
            cancelLabel: ru.common.cancel,
          });
          return confirmed ? moveDataFolder(ctx.db, ctx.paths, folder) : null;
        },
        resetDataFolder: () => resetDataFolder(ctx.paths),

        about: () => {
          const info = ctx.platform.appInfo();
          return {
            ...info,
            dataDir: ctx.paths.dataDir,
            modules: ctx.modules.map((m) => m.id),
            schema: schemaVersions(ctx.db),
            dbFile: ctx.paths.dbFile,
            logFile: ctx.paths.logFile,
            autostartSupported: info.isPackaged && (info.platform === 'win32' || info.platform === 'darwin'),
          };
        },
        relaunch: () => ctx.platform.relaunch(),
        linkStatus: () => ctx.platform.linkGuard?.() ?? null,
        linkTrust: ({ path, trust }) => {
          const now = ctx.settings.section('app').linkTrusted.filter((p) => p.toLowerCase() !== path.toLowerCase());
          const next = trust ? [...now, path] : now;
          ctx.settings.update('app', { linkTrusted: next });
          ctx.activity.add('settings', trust ? 'link.trust' : 'link.untrust', { path });
          return next;
        },
        linkCloseNow: () => {
          ctx.settings.update('app', { llivelLink: false });
          ctx.platform.setLink(false);
          ctx.activity.add('settings', 'link.closed', {});
          ctx.platform.relaunch();
        },
      }),
    ];
  },
});

