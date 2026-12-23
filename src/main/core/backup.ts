import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, open } from 'node:fs/promises';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { strFromU8, strToU8, unzipSync, Zip, ZipDeflate, zipSync } from 'fflate';
import { z } from 'zod';
import { BRAND, LEGACY_BACKUP_APPS } from '@shared/brand';
import { DeskError } from '@shared/ipc';
import type { Db } from '../db/connection';
import { schemaVersions } from '../db/migrate';
import type { AppPaths } from './context';
import { Breather } from './breathe';
import type { Logger } from './logger';

/**
 * Full backup = zip of a consistent DB snapshot (VACUUM INTO) + theme.json + persona.md + manifest.
 * secrets.json is deliberately NOT included: it is encrypted for this Windows user only.
 *
 * Restore is two-phase because Windows cannot replace an open database file: the import stages
 * `*.restore` files plus a marker; `applyPendingRestore()` swaps them in at the next start,
 * before the database is opened. The previous database is kept as `desk.db.bak-<timestamp>`.
 */
export const BACKUP_APP = BRAND.name;

const ManifestSchema = z.object({
  app: z.enum([BACKUP_APP, ...LEGACY_BACKUP_APPS]),
  format: z.literal(1),
  version: z.string(),
  createdAt: z.string(),
  schema: z.record(z.string(), z.number().int()),
});
export type BackupManifest = z.infer<typeof ManifestSchema>;

const SQLITE_HEADER = 'SQLite format 3\u0000';
const RESTORE_MARKER = 'restore.json';
const OPTIONAL_FILES = [
  ['theme.json', 'themeFile'],
  ['persona.md', 'personaFile'],
] as const;

export function createBackup(db: Db, paths: AppPaths, appVersion: string, now: Date): { bytes: Uint8Array; manifest: BackupManifest } {
  const snapshot = join(paths.dataDir, `.backup-${now.getTime()}.db`);
  try {
    db.prepare('VACUUM INTO ?').run(snapshot);
    const manifest: BackupManifest = { app: BACKUP_APP, format: 1, version: appVersion, createdAt: now.toISOString(), schema: schemaVersions(db) };
    const files: Record<string, Uint8Array> = {
      'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
      'desk.db': new Uint8Array(readFileSync(snapshot)),
    };
    for (const [name, key] of OPTIONAL_FILES) {
      if (existsSync(paths[key])) files[name] = new Uint8Array(readFileSync(paths[key]));
    }
    return { bytes: zipSync(files, { level: 6 }), manifest };
  } finally {
    rmSync(snapshot, { force: true });
  }
}

const AUTO_KEEP = 14;
const AUTO_NAME = /^auto-\d{4}-\d{2}-\d{2}\.zip$/;

/** A zip of these files written to `to`, the big ones read and packed a megabyte at a time with a turn between. */
async function zipSoft(to: string, files: [name: string, data: Uint8Array | { path: string }][]): Promise<void> {
  const out = createWriteStream(to);
  const air = new Breather(25);
  let failed: Error | null = null;
  const zip = new Zip((err, chunk, final) => {
    if (err) failed = err;
    else out.write(chunk);
    if (final || err) out.end();
  });
  const closed = new Promise<void>((resolve, reject) => {
    out.on('close', resolve);
    out.on('error', reject);
  });
  for (const [name, data] of files) {
    const entry = new ZipDeflate(name, { level: 6 });
    zip.add(entry);
    if (data instanceof Uint8Array) {
      entry.push(data, true);
      continue;
    }
    const fh = await open(data.path, 'r');
    try {
      const size = (await fh.stat()).size;
      const buf = Buffer.alloc(1 << 20);
      let at = 0;
      if (!size) entry.push(new Uint8Array(0), true);
      while (at < size) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, at);
        if (!bytesRead) throw new Error(`${name}: file ended early`);
        at += bytesRead;
        entry.push(new Uint8Array(buf.subarray(0, bytesRead)), at >= size);
        await air.breathe();
      }
    } finally {
      await fh.close();
    }
  }
  zip.end();
  await closed;
  if (failed) throw failed;
}

/**
 * One backup per calendar day in `<data>/backups`, the last 14 kept; at every start and every few hours, and the
 * work only when today's copy is not there yet. Soft (23.12, the speedometer): the copy of a 330 MB base and its zip
 * held REVERSE 9–11 s at once in the morning; now the zip is packed a megabyte at a time with the window and the jobs
 * running between, and only the snapshot itself (~2 s) is one piece. Returns the file written, or null when today's
 * copy already exists.
 */
export async function autoBackup(db: Db, paths: AppPaths, appVersion: string, now: Date, log: Logger): Promise<string | null> {
  const dir = join(paths.dataDir, 'backups');
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const file = join(dir, `auto-${day}.zip`);
  if (existsSync(file)) return null;
  const snapshot = join(paths.dataDir, `.backup-${now.getTime()}.db`);
  const tmp = `${file}.tmp`;
  try {
    mkdirSync(dir, { recursive: true });
    // VACUUM INTO leaves the free pages out: 76 MB packed instead of 109 MB for a page copy (better-sqlite3's soft
    // `backup`), and the disk C is nearly full; it holds REVERSE ~2 s, once a day
    db.prepare('VACUUM INTO ?').run(snapshot);
    const manifest: BackupManifest = { app: BACKUP_APP, format: 1, version: appVersion, createdAt: now.toISOString(), schema: schemaVersions(db) };
    const files: [string, Uint8Array | { path: string }][] = [
      ['manifest.json', strToU8(JSON.stringify(manifest, null, 2))],
      ['desk.db', { path: snapshot }],
    ];
    for (const [name, key] of OPTIONAL_FILES) {
      if (existsSync(paths[key])) files.push([name, new Uint8Array(readFileSync(paths[key]))]);
    }
    await zipSoft(tmp, files);
    renameSync(tmp, file);
    const old = readdirSync(dir).filter((n) => AUTO_NAME.test(n)).sort().slice(0, -AUTO_KEEP);
    for (const name of old) rmSync(join(dir, name), { force: true });
    log.info(`auto backup written: ${file}`);
    return file;
  } catch (error) {
    rmSync(tmp, { force: true });
    log.warn('auto backup failed', error);
    return null;
  } finally {
    rmSync(snapshot, { force: true });
  }
}

const MIRROR_KEEP = 30;

/** The second place for the daily copies: another disk, so one dead drive does not take the base and its copies together. */
export function defaultMirrorDir(env: NodeJS.ProcessEnv = process.env, platform = process.platform, exists = existsSync): string | null {
  if (env['S3X_BACKUP_MIRROR']) return env['S3X_BACKUP_MIRROR'];
  return platform === 'win32' && exists('D:/') ? 'D:/S3X_Backups/REVERSE' : null;
}

/**
 * Copies the daily backups that the mirror does not have yet (or has with another size) and keeps the last 30 there.
 * Never throws: a missing disk only means no second copy today. Returns how many files were copied.
 */
export async function mirrorBackups(paths: AppPaths, mirrorDir: string | null, log: Logger): Promise<number> {
  if (!mirrorDir) return 0;
  const dir = join(paths.dataDir, 'backups');
  try {
    if (!existsSync(dir)) return 0;
    mkdirSync(mirrorDir, { recursive: true });
    let copied = 0;
    for (const name of readdirSync(dir).filter((n) => AUTO_NAME.test(n))) {
      const from = join(dir, name);
      const to = join(mirrorDir, name);
      if (existsSync(to) && statSync(to).size === statSync(from).size) continue;
      // off the main thread: a 100 MB copy held the window for a second
      await copyFile(from, `${to}.tmp`);
      renameSync(`${to}.tmp`, to);
      copied += 1;
    }
    const old = readdirSync(mirrorDir).filter((n) => AUTO_NAME.test(n)).sort().slice(0, -MIRROR_KEEP);
    for (const name of old) rmSync(join(mirrorDir, name), { force: true });
    if (copied) log.info(`backups mirrored to ${mirrorDir}: ${copied}`);
    return copied;
  } catch (error) {
    log.warn(`backup mirror failed (${mirrorDir})`, error);
    return 0;
  }
}

const BEFORE_KEEP = 12;
const BEFORE_NAME = /^before-\d{8}-\d{6}-[a-z-]+\.zip$/;

/**
 * A safety copy taken right before something that rewrites a lot (a lead import, a database update), kept next to the daily ones.
 * The name starts with the time, so the oldest sort first; the last 12 are kept. Never throws: a failed copy must not stop the work it guards.
 */
export function snapshotBefore(db: Db, paths: AppPaths, appVersion: string, now: Date, label: string, log: Logger): string | null {
  const dir = join(paths.dataDir, 'backups');
  const p2 = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`;
  const file = join(dir, `before-${stamp}-${label.replace(/[^a-z-]/g, '-')}.zip`);
  try {
    mkdirSync(dir, { recursive: true });
    const { bytes } = createBackup(db, paths, appVersion, now);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, file);
    const old = readdirSync(dir).filter((n) => BEFORE_NAME.test(n)).sort().slice(0, -BEFORE_KEEP);
    for (const name of old) rmSync(join(dir, name), { force: true });
    log.info(`safety copy before ${label}: ${file}`);
    return file;
  } catch (error) {
    log.warn(`safety copy before ${label} failed`, error);
    return null;
  }
}

export interface InspectedBackup {
  manifest: BackupManifest;
  schema: Record<string, number>;
  files: Record<string, Uint8Array>;
}

/** Validates an archive: manifest, SQLite header, integrity check, schema not newer than this build. */
export function inspectBackup(bytes: Uint8Array, knownSchema: Record<string, number>): InspectedBackup {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new DeskError('VALIDATION', 'not a zip archive');
  }
  const manifestRaw = files['manifest.json'];
  const dbBytes = files['desk.db'];
  if (!manifestRaw || !dbBytes) throw new DeskError('VALIDATION', 'archive is not an S3X backup');
  let manifest: BackupManifest;
  try {
    manifest = ManifestSchema.parse(JSON.parse(strFromU8(manifestRaw)));
  } catch {
    throw new DeskError('VALIDATION', 'backup manifest is invalid');
  }
  if (strFromU8(dbBytes.subarray(0, 16)) !== SQLITE_HEADER) throw new DeskError('VALIDATION', 'backup does not contain an SQLite database');

  const probe = new Database(Buffer.from(dbBytes));
  try {
    const integrity = probe.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new DeskError('VALIDATION', `database integrity check failed: ${String(integrity)}`);
    const schema = schemaVersions(probe);
    for (const [module, version] of Object.entries(schema)) {
      const known = knownSchema[module];
      if (known !== undefined && version > known) {
        throw new DeskError('CONFLICT', `backup was made by a newer app version (${module} v${version} > v${known})`);
      }
    }
    return { manifest, schema, files };
  } finally {
    probe.close();
  }
}

export function stageRestore(paths: AppPaths, backup: InspectedBackup): void {
  mkdirSync(paths.dataDir, { recursive: true });
  writeFileSync(`${paths.dbFile}.restore`, backup.files['desk.db']!);
  const staged: string[] = [];
  for (const [name, key] of OPTIONAL_FILES) {
    const content = backup.files[name];
    if (!content) continue;
    writeFileSync(`${paths[key]}.restore`, content);
    staged.push(key);
  }
  writeFileSync(join(paths.dataDir, RESTORE_MARKER), JSON.stringify({ createdAt: backup.manifest.createdAt, staged }), 'utf8');
}

/** Called at startup before the database is opened. Returns true if a backup was restored. */
export function applyPendingRestore(paths: AppPaths, log: Logger, now: Date = new Date()): boolean {
  const marker = join(paths.dataDir, RESTORE_MARKER);
  if (!existsSync(marker) || !existsSync(`${paths.dbFile}.restore`)) {
    rmSync(marker, { force: true });
    return false;
  }
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  if (existsSync(paths.dbFile)) renameSync(paths.dbFile, `${paths.dbFile}.bak-${stamp}`);
  for (const suffix of ['-wal', '-shm']) rmSync(`${paths.dbFile}${suffix}`, { force: true });
  renameSync(`${paths.dbFile}.restore`, paths.dbFile);
  for (const [, key] of OPTIONAL_FILES) {
    if (existsSync(`${paths[key]}.restore`)) renameSync(`${paths[key]}.restore`, paths[key]);
  }
  rmSync(marker, { force: true });
  log.info(`backup restored; previous database kept as desk.db.bak-${stamp}`);
  return true;
}
