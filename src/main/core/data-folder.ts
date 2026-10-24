import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { DeskError } from '@shared/ipc';
import type { Db } from '../db/connection';
import { writeDataDirOverride } from '../paths';
import type { AppPaths } from './context';

/**
 * Moves the data folder: copies a consistent snapshot of the database and the side files into
 * `target` (unless it already holds a desk.db, which is then used as is) and records the choice in
 * `<userData>/location.json`. Takes effect after a restart.
 */
export function moveDataFolder(db: Db, paths: AppPaths, target: string): { path: string; copied: boolean } {
  if (!isAbsolute(target)) throw new DeskError('VALIDATION', 'folder path must be absolute');
  const dest = resolve(target);
  if (dest === resolve(paths.dataDir)) throw new DeskError('CONFLICT', 'this is already the data folder');
  mkdirSync(dest, { recursive: true });
  const destDb = join(dest, 'desk.db');
  let copied = false;
  if (!existsSync(destDb)) {
    db.prepare('VACUUM INTO ?').run(destDb);
    for (const file of [paths.themeFile, paths.personaFile, paths.secretsFile]) {
      if (existsSync(file)) copyFileSync(file, join(dest, basename(file)));
    }
    copied = true;
  }
  writeDataDirOverride(paths.userData, resolve(dest) === resolve(paths.userData) ? null : dest);
  return { path: dest, copied };
}

export function resetDataFolder(paths: AppPaths): void {
  writeDataDirOverride(paths.userData, null);
}
