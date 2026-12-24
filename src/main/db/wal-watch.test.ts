import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTestApp, type TestApp } from '../testing/harness';
import { openDatabase } from './connection';
import { WAL_BIG, walWatch } from './wal-watch';

let app: TestApp | null = null;
let dir = '';
afterEach(() => {
  app?.close();
  app = null;
  try {
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // the second engine (libsql) lets go of a closed file late on Windows: the folder stays in the system's temp
  }
  dir = '';
});

describe('the write-ahead log’s watch (23.12)', () => {
  it('a big log folded back is fine; one held by an open read is a broken job until the read ends', () => {
    app = createTestApp({ now: '2026-12-23T10:00:00Z' });
    dir = mkdtempSync(path.join(tmpdir(), 's3x-wal-'));
    const file = path.join(dir, 'x.db');
    const db = openDatabase(file);
    db.exec('CREATE TABLE t (x TEXT)');
    db.prepare('INSERT INTO t VALUES (?)').run('first');
    const ctx = { db, health: app.ctx.health };
    const big = () => WAL_BIG + 1; // the size is played, the checkpoint is real
    expect(walWatch(ctx)).toBe('small');
    expect(statSync(`${file}-wal`).size).toBeGreaterThan(0);
    expect(walWatch(ctx, big)).toBe('folded');
    // a second connection begins a read and keeps it open: what is written after it cannot be folded back
    const reader = openDatabase(file, { readonly: true });
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) FROM t').get();
    db.prepare('INSERT INTO t VALUES (?)').run('second');
    expect(walWatch(ctx, big)).toBe('stuck');
    expect(app.ctx.health.broken().find((b) => b.job === 'db.wal')?.lastError).toMatch(/не сворачивается/);
    reader.exec('COMMIT');
    reader.close();
    expect(walWatch(ctx, big)).toBe('folded');
    expect(app.ctx.health.broken()).toHaveLength(0);
    db.close();
  });
});
