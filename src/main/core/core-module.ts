import { activityContract, actionsContract, appContract, shellContract, teamContract, windowContract, type TeamStateDto, type UpdateStatus } from '@shared/contracts/core';
import { join } from 'node:path';
import { DeskError } from '@shared/ipc';
import { isHttpUrl } from '@shared/text';
import type { SearchHit } from '@shared/types';
import { migrationsFromFiles } from '../db/migrate';
import { implement } from '../ipc/router';
import { defineModule } from '../module-types';
import type { AppContext } from './context';
import { latestRelease, readTeam, TEAM_TOKEN_SECRET, writeTeam } from './team';
import { MECHANICS } from '@shared/mechanics';

const migrations = migrationsFromFiles(
  import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }),
);

/** Merges hits from every module, round-robin so one module cannot crowd out the others. */
function globalSearch(ctx: AppContext, query: string, limit: number): SearchHit[] {
  const perModule: SearchHit[][] = [];
  for (const module of ctx.modules) {
    if (!module.search) continue;
    try {
      perModule.push(module.search(ctx, query, limit));
    } catch (error) {
      ctx.log.warn(`search in ${module.id} failed`, error);
    }
  }
  const merged: SearchHit[] = [];
  for (let i = 0; merged.length < limit && perModule.some((hits) => i < hits.length); i += 1) {
    for (const hits of perModule) {
      const hit = hits[i];
      if (hit && merged.length < limit) merged.push(hit);
    }
  }
  return merged;
}

/** Always-on core: migrations for shared tables plus app/window/shell/actions/activity IPC. */
export const coreModule = defineModule({
  id: 'core',
  migrations,
  counters: (ctx) => {
    const pending = ctx.actions.pendingCount();
    const broken = ctx.health.broken().length;
    return [
      { id: 'actions.pending', module: 'core', value: pending, tone: pending > 0 ? 'warn' : 'default', target: { screen: 'pending' } },
      ...(broken > 0 ? [{ id: 'jobs.broken', module: 'core', value: broken, tone: 'warn' as const }] : []),
    ];
  },
  ipc: (ctx) => [
    implement(appContract, {
      info: () => ({ ...ctx.platform.appInfo(), dataDir: ctx.paths.dataDir }),
      modules: () => ctx.modules.filter((m) => m.id !== 'core').map((m) => m.id),
      search: ({ q, limit }) => globalSearch(ctx, q, limit),
    }),
    implement(teamContract, {
      state: () => teamState(ctx),
      save: (input) => {
        if (input.mode === 'shared' && input.url && !/^libsql:\/\/[a-z0-9.-]+$/i.test(input.url)) throw new DeskError('VALIDATION', 'адрес общей базы вида libsql://имя.turso.io');
        if (input.mode === 'shared' && !input.member) throw new DeskError('VALIDATION', 'нужно короткое имя этого человека (латиницей)');
        writeTeam(join(ctx.paths.dataDir, 'team.json'), input);
        return teamState(ctx);
      },
      checkUpdate: () => ctx.platform.teamRuntime?.().checkUpdate(),
      installUpdate: () => ctx.platform.teamRuntime?.().installUpdate(),
      restart: () => ctx.platform.relaunch(),
    }),
    implement(windowContract, {
      minimize: () => ctx.platform.windowControl('minimize'),
      toggleMaximize: () => {
        ctx.platform.windowControl('toggleMaximize');
        return ctx.platform.isMaximized();
      },
      toggleFullScreen: () => {
        ctx.platform.windowControl('toggleFullScreen');
        return ctx.platform.isMaximized();
      },
      close: () => ctx.platform.windowControl('close'),
      state: () => ({ maximized: ctx.platform.isMaximized() }),
      bounds: () => ctx.platform.windowBounds(),
      setBounds: (input) => ctx.platform.setWindowBounds(input),
      passThrough: ({ through }) => ctx.platform.setMousePassThrough(through),
    }),
    implement(shellContract, {
      openExternal: async ({ url }) => {
        if (!isHttpUrl(url)) throw new DeskError('FORBIDDEN', 'only http(s) links can be opened');
        await ctx.platform.openExternal(url);
      },
      copyText: ({ text }) => ctx.platform.copyText(text),
    }),
    implement(actionsContract, {
      list: ({ statuses, limit }) => ctx.actions.list(statuses ? { statuses, limit } : { limit }),
      pendingCount: () => ctx.actions.pendingCount(),
      // the IPC handler is the only caller of confirm(): it runs because the user clicked a button
      confirm: ({ id }) => ctx.actions.confirm(id, { by: 'user' }),
      reject: ({ id }) => ctx.actions.reject(id),
      clearFinished: () => ctx.actions.clearFinished(),
      journal: ({ limit }) => ctx.actions.journal(limit),
      undo: ({ id }) => ctx.actions.undo(id),
      mechanics: () =>
        ctx.actions.changesByPrefix(MECHANICS.map((m) => m.prefix)).map((c, i) => ({ id: MECHANICS[i]!.id, alive: c.alive, undone: c.undone, lastAt: c.lastAt })),
      undoMechanic: ({ id }) => ctx.actions.undoMechanic(MECHANICS.find((m) => m.id === id)!.prefix),
    }),
    implement(activityContract, {
      list: ({ limit, beforeId }) => ctx.activity.list(limit, beforeId),
    }),
  ],
});

const OFF: UpdateStatus = { status: 'off', version: null, percent: 0, error: null, checkedAt: null };

/** The team screen: team.json, whether the token is set, who is online, the newest release and the updater. */
function teamState(ctx: AppContext): TeamStateDto {
  const saved = readTeam(join(ctx.paths.dataDir, 'team.json'));
  const rt = ctx.platform.teamRuntime?.();
  let presence: TeamStateDto['presence'] = [];
  let latest: TeamStateDto['latest'] = null;
  try {
    const now = ctx.clock.now().getTime();
    presence = (ctx.db.prepare('SELECT member, role, version, seen_at FROM team_presence ORDER BY member').all() as { member: string; role: string; version: string; seen_at: string }[]).map((r) => ({
      member: r.member,
      role: r.role,
      version: r.version,
      seenAt: r.seen_at,
      online: now - Date.parse(r.seen_at) < 90_000,
    }));
    latest = latestRelease(ctx.db);
  } catch {
    // the tables come with the shared mode; an old database has none yet
  }
  const started = rt?.started ?? ctx.team;
  return {
    ...saved,
    tokenSet: ctx.secrets.status()[TEAM_TOKEN_SECRET] === true,
    shared: rt?.shared ?? false,
    problem: rt?.problem ?? null,
    version: ctx.platform.appInfo().version,
    required: rt?.required ?? null,
    presence,
    latest,
    update: rt?.update() ?? OFF,
    restartNeeded: JSON.stringify(started) !== JSON.stringify(saved),
    release: rt?.release?.() ?? null,
  };
}
