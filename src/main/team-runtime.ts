import { join } from 'node:path';
import type { AppContext, AppPaths } from './core/context';
import type { Logger } from './core/logger';
import { guardVersion, heartbeat, latestRelease, type Team } from './core/team';
import { openDatabase, openSyncedDatabase, type Db } from './db/connection';

export const teamFile = (paths: AppPaths): string => join(paths.dataDir, 'team.json');
export const deviceFile = (paths: AppPaths): string => join(paths.dataDir, 'device-settings.json');
export const replicaFile = (paths: AppPaths): string => join(paths.dataDir, 'team-replica.db');

export interface OpenedDb {
  db: Db;
  /** true = the team database (a replica of Turso); false = this computer's own desk.db */
  shared: boolean;
  /** pulls the others' changes; true when something new arrived */
  pull: () => boolean;
  /** why the shared database could not be opened, when it could not */
  problem: string | null;
}

/**
 * Opens the database this computer works with. In the shared mode that is the replica of the team database; when it
 * cannot be opened (no token yet, no network on the very first start) the computer does NOT fall back to its old
 * desk.db silently, because two copies of the truth are worse than none: it opens desk.db read-only for looking and
 * says why.
 */
export function openForTeam(paths: AppPaths, team: Team, token: string | null, log: Logger): OpenedDb {
  if (team.mode !== 'shared') return { db: openDatabase(paths.dbFile), shared: false, pull: () => false, problem: null };
  if (!team.url || !token) {
    return { db: openDatabase(paths.dbFile, { readonly: true }), shared: false, pull: () => false, problem: 'общая база не настроена: нет адреса или токена (Настройки → Команда)' };
  }
  try {
    const db = openSyncedDatabase(replicaFile(paths), { url: team.url, authToken: token });
    let last = -1;
    const pull = (): boolean => {
      try {
        const r = db.sync() as { frame_no?: number; frames_synced?: number } | undefined;
        const frame = r?.frame_no ?? -1;
        const changed = (r?.frames_synced ?? 0) > 0 || (frame !== last && last !== -1);
        last = frame;
        return changed;
      } catch (error) {
        log.warn('team: sync failed (offline?)', error);
        return false;
      }
    };
    pull();
    log.info(`team: shared database opened (${team.role}, ${team.member || 'no name'})`);
    return { db, shared: true, pull, problem: null };
  } catch (error) {
    log.error('team: the shared database did not open', error);
    return {
      db: openDatabase(paths.dbFile, { readonly: true }),
      shared: false,
      pull: () => false,
      problem: `общая база не открылась: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`,
    };
  }
}

/**
 * The shared mode at run time: pulls the others' changes every few seconds and tells the screens, says "I am here"
 * every half minute, and watches the release table so a new version is fetched at once. Returns a stop function.
 */
export function startTeamLoops(
  ctx: AppContext,
  opened: OpenedDb,
  version: string,
  onNewRelease: (version: string, summary: string) => void,
): () => void {
  if (!opened.shared) return () => undefined;
  const namespaces = ctx.modules.map((m) => m.id);
  let announced = '';
  const look = (): void => {
    const rel = latestRelease(ctx.db);
    if (rel && rel.version !== announced && rel.version !== version) {
      announced = rel.version;
      onNewRelease(rel.version, rel.summary);
    }
  };
  const syncTimer = setInterval(() => {
    if (!opened.pull()) return;
    ctx.settings.invalidate();
    for (const ns of namespaces) ctx.events.emit({ type: 'data:changed', namespace: ns });
    look();
  }, 5_000);
  const beat = (): void => {
    try {
      heartbeat(ctx.db, ctx.team, version, ctx.clock);
    } catch (error) {
      ctx.log.warn('team: heartbeat failed', error);
    }
  };
  beat();
  look();
  const beatTimer = setInterval(beat, 30_000);
  return () => {
    clearInterval(syncTimer);
    clearInterval(beatTimer);
  };
}

/** The version guard at start: the required version when this app is too old for the shared database, else null. */
export function checkVersionFloor(ctx: AppContext, opened: OpenedDb, version: string): string | null {
  if (!opened.shared) return null;
  try {
    return guardVersion(ctx.db, version, ctx.clock);
  } catch (error) {
    ctx.log.warn('team: version guard failed', error);
    return null;
  }
}
