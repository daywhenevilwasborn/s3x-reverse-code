import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyPendingRestore, autoBackup, defaultMirrorDir, inspectBackup, mirrorBackups, snapshotBefore } from '@main/core/backup';
import { schemaVersions } from '@main/db/migrate';
import { silentLogger } from '@main/core/logger';
import { readDataDirOverride } from '@main/paths';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { dashboardContract } from '@modules/dashboard/contract';
import { leadsContract } from '@modules/leads/contract';
import { settingsContract } from './contract';

const ALL_BUT_SYSTEM = ['dashboard', 'leads', 'templates', 'projects', 'tasks', 'content', 'notes', 'signals', 'settings'];

let app: TestApp;
afterEach(() => app?.close());

describe('settings module', () => {
  it('updates sections with validation and never returns secret values', async () => {
    app = createTestApp({ modules: ['settings'] });
    const api = app.client(settingsContract);
    const updated = await api.update({ section: 'outreach', patch: { limits: { email: 8 }, portfolioUrl: 'https://s3x.example/work' } });
    expect(updated.outreach.limits).toMatchObject({ email: 8, facebook: 3 });
    await expect(api.update({ section: 'feeds', patch: { webhookPort: 80 } })).rejects.toMatchObject({ code: 'VALIDATION' });
    const status = await api.setSecret({ key: 'assistant.apiKey', value: 'sk-live-abcdef123456' });
    expect(status['assistant.apiKey']).toBe(true);
    expect(JSON.stringify(await api.secrets())).not.toContain('sk-live');
    expect(readFileSync(app.paths.secretsFile, 'utf8')).not.toContain('sk-live-abcdef123456');
  });

  it('applies autostart through the platform when the switch changes', async () => {
    app = createTestApp({ modules: ['settings'] });
    await app.client(settingsContract).update({ section: 'app', patch: { autostart: true } });
    expect(app.platform.autostart).toBe(true);
  });

  it('stores only known theme tokens with safe values', async () => {
    app = createTestApp({ modules: ['settings'] });
    const api = app.client(settingsContract);
    const saved = await api.saveTheme({ tokens: { '--bg': '#0A0A0A', '--accent': 'red; background:url(x)', '--radius': '3px', '--evil': '#ffffff', '--font-size': '99px' } });
    expect(saved).toEqual({ '--bg': '#0a0a0a', '--radius': '3px' });
    expect(await api.theme()).toEqual(saved);
    expect(await api.resetTheme()).toEqual({});
  });

  it('loads demo data for every module in one go and removes exactly it', async () => {
    app = createTestApp({ modules: ALL_BUT_SYSTEM });
    const api = app.client(settingsContract);
    const own = await app.client(leadsContract).create({ name: 'Моя запись', channel: 'email' });
    const { inserted } = await api.loadDemo();
    expect(inserted).toBeGreaterThan(40);
    await expect(api.loadDemo()).rejects.toMatchObject({ code: 'CONFLICT' });

    const summary = await app.client(dashboardContract).summary();
    expect(summary.counters.map((c) => c.id)).toEqual(expect.arrayContaining(['actions.pending', 'leads.toContact', 'leads.followUpsDue', 'tasks.open', 'signals.unread']));
    expect(summary.counters.find((c) => c.id === 'leads.followUpsDue')?.value).toBeGreaterThan(0);
    expect(summary.meters.find((m) => m.id === 'leads.facebook')).toMatchObject({ value: 1, max: 3 });
    expect(summary.deadlines.length).toBeGreaterThan(5);
    expect(summary.activity.length).toBeGreaterThan(10);

    await api.removeDemo();
    expect((await app.client(leadsContract).list()).items.map((l) => l.id)).toEqual([own.id]);
    expect(await api.demoStatus()).toEqual({ loaded: false, records: 0 });
  });

  it('exports a zip backup that validates and restores at the next start', async () => {
    app = createTestApp({ modules: ALL_BUT_SYSTEM });
    const api = app.client(settingsContract);
    await api.loadDemo();
    await api.saveTheme({ tokens: { '--bg': '#010203' } });
    const zip = join(app.paths.dataDir, 'backup.zip');
    app.platform.nextSaveFile = zip;
    const exported = await api.exportBackup();
    expect(exported?.bytes).toBeGreaterThan(1000);

    const known = Object.fromEntries(app.ctx.modules.map((m) => [m.id, m.migrations.length]));
    const inspected = inspectBackup(new Uint8Array(readFileSync(zip)), known);
    expect(inspected.manifest.schema).toMatchObject({ core: 5, leads: 7 });
    expect(() => inspectBackup(new Uint8Array(readFileSync(zip)), { ...known, leads: 0 })).toThrow(/newer app version/);
    expect(() => inspectBackup(new Uint8Array([1, 2, 3]), known)).toThrow(/zip/);

    app.platform.nextOpenFiles = [zip];
    expect(await api.importBackup()).toMatchObject({ staged: true });
    // the in-memory test DB is not a file: emulate the next start on the data folder
    expect(applyPendingRestore(app.paths, silentLogger)).toBe(true);
    const restored = new Database(app.paths.dbFile, { readonly: true });
    expect((restored.prepare('SELECT COUNT(*) AS n FROM leads').get() as { n: number }).n).toBe(14);
    restored.close();
    expect(readFileSync(app.paths.themeFile, 'utf8')).toContain('#010203');
    expect(applyPendingRestore(app.paths, silentLogger)).toBe(false);
  });

  it('moves the data folder by copying a snapshot and recording location.json', async () => {
    app = createTestApp({ modules: ['settings', 'leads'] });
    await app.client(leadsContract).create({ name: 'Перенос', channel: 'email' });
    const target = join(app.paths.dataDir, 'moved');
    app.platform.nextFolder = target;
    expect(await app.client(settingsContract).changeDataFolder()).toEqual({ path: target, copied: true });
    expect(existsSync(join(target, 'desk.db'))).toBe(true);
    expect(readDataDirOverride(app.paths.userData)).toBe(target);
  });
});

describe('auto backup', () => {
  it('writes one validated copy per day and keeps the last fourteen', async () => {
    app = createTestApp({ modules: ['settings'] });
    const dir = join(app.paths.dataDir, 'backups');
    const days = Array.from({ length: 16 }, (_, i) => new Date(2026, 9, 1 + i, 12));
    for (const day of days) expect(await autoBackup(app.ctx.db, app.paths, '0.1.0', day, silentLogger)).not.toBeNull();
    expect(await autoBackup(app.ctx.db, app.paths, '0.1.0', days[15]!, silentLogger)).toBeNull();
    const names = readdirSync(dir).sort();
    expect(names).toHaveLength(14);
    expect(names[0]).toBe('auto-2026-10-03.zip');
    const known = schemaVersions(app.ctx.db);
    expect(inspectBackup(new Uint8Array(readFileSync(join(dir, names[13]!))), known).manifest.app).toBeTruthy();
  });

  it('a base of several megabytes is copied page by page and packed a megabyte at a time, into a whole copy (23.12)', async () => {
    app = createTestApp({ modules: ['settings'] });
    // 5 MB that do not pack (random), made by SQL itself: libsql brings the process down on a bound Buffer
    app.ctx.db.exec('CREATE TABLE zz_big (b BLOB)');
    app.ctx.db.exec('WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40) INSERT INTO zz_big (b) SELECT randomblob(131072) FROM n');
    const file = await autoBackup(app.ctx.db, app.paths, '0.1.0', new Date(2026, 11, 23, 9), silentLogger);
    expect(file).not.toBeNull();
    const back = inspectBackup(new Uint8Array(readFileSync(file!)), schemaVersions(app.ctx.db));
    expect(back.manifest.version).toBe('0.1.0');
    // the copy is the base: the big table came through whole
    const dir = join(app.paths.dataDir, 'check');
    mkdirSync(dir, { recursive: true });
    const copy = join(dir, 'desk.db');
    writeFileSync(copy, unzipSync(new Uint8Array(readFileSync(file!)))['desk.db']!);
    const db = new Database(copy, { readonly: true });
    expect(db.prepare('SELECT COUNT(*) AS n, SUM(length(b)) AS bytes FROM zz_big').get()).toEqual({ n: 40, bytes: 40 * 128 * 1024 });
    db.close();
    // no half-written file or snapshot is left behind
    expect(readdirSync(app.paths.dataDir).filter((n) => n.startsWith('.backup-'))).toEqual([]);
    expect(readdirSync(join(app.paths.dataDir, 'backups')).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('mirrors the daily copies to a second place, once, and keeps thirty there', async () => {
    app = createTestApp({ modules: ['settings'] });
    const mirror = join(app.paths.dataDir, 'mirror-disk');
    const days = Array.from({ length: 3 }, (_, i) => new Date(2026, 9, 1 + i, 12));
    for (const day of days) await autoBackup(app.ctx.db, app.paths, '0.1.0', day, silentLogger);
    expect(await mirrorBackups(app.paths, mirror, silentLogger)).toBe(3);
    expect(await mirrorBackups(app.paths, mirror, silentLogger)).toBe(0);
    expect(readdirSync(mirror).sort()).toEqual(['auto-2026-10-01.zip', 'auto-2026-10-02.zip', 'auto-2026-10-03.zip']);
    expect(await mirrorBackups(app.paths, null, silentLogger)).toBe(0);
    expect(defaultMirrorDir({ S3X_BACKUP_MIRROR: 'E:/x' }, 'win32', () => true)).toBe('E:/x');
    expect(defaultMirrorDir({}, 'win32', () => true)).toBe('D:/S3X_Backups/REVERSE');
    expect(defaultMirrorDir({}, 'win32', () => false)).toBeNull();
  });

  it('takes a safety copy before a risky step, separate from the daily ones, and keeps the last twelve', async () => {
    app = createTestApp({ modules: ['settings'] });
    const dir = join(app.paths.dataDir, 'backups');
    const times = Array.from({ length: 14 }, (_, i) => new Date(2026, 9, 20, 10, i, 0));
    for (const t of times) expect(snapshotBefore(app.ctx.db, app.paths, '0.1.0', t, 'import', silentLogger)).not.toBeNull();
    await autoBackup(app.ctx.db, app.paths, '0.1.0', times[0]!, silentLogger);
    const names = readdirSync(dir).sort();
    expect(names.filter((n) => n.startsWith('before-'))).toHaveLength(12);
    expect(names).toContain('before-20261020-101300-import.zip');
    expect(names).not.toContain('before-20261020-100000-import.zip');
    expect(names).toContain('auto-2026-10-20.zip');
    expect(inspectBackup(new Uint8Array(readFileSync(join(dir, 'before-20261020-101300-import.zip'))), schemaVersions(app.ctx.db)).manifest.app).toBeTruthy();
  });
});
