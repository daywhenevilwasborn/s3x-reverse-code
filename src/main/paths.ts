import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { AppPaths } from './core/context';

/**
 * Data folder resolution. By default everything lives in Electron's userData folder
 * (%APPDATA%\S3X DESK on Windows). Settings → Data can move it; the choice is stored in
 * `<userData>/location.json` because the database itself cannot hold its own location.
 */
const LOCATION_FILE = 'location.json';

export function readDataDirOverride(userData: string): string | null {
  const file = join(userData, LOCATION_FILE);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { dataDir?: unknown };
    return typeof parsed.dataDir === 'string' && isAbsolute(parsed.dataDir) ? parsed.dataDir : null;
  } catch {
    return null;
  }
}

export function writeDataDirOverride(userData: string, dataDir: string | null): void {
  const file = join(userData, LOCATION_FILE);
  writeFileSync(file, JSON.stringify(dataDir ? { dataDir } : {}, null, 2), 'utf8');
}

export function dataPaths(userData: string, dataDir: string): AppPaths {
  return {
    userData,
    dataDir,
    dbFile: join(dataDir, 'desk.db'),
    themeFile: join(dataDir, 'theme.json'),
    personaFile: join(dataDir, 'persona.md'),
    secretsFile: join(dataDir, 'secrets.json'),
    logFile: join(dataDir, 'desk.log'),
  };
}

export function resolveAppPaths(userData: string): AppPaths {
  const override = readDataDirOverride(userData);
  const dataDir = override ?? userData;
  mkdirSync(dataDir, { recursive: true });
  return dataPaths(userData, dataDir);
}
