import { describe, expect, it } from 'vitest';
import { openMemoryDatabase } from '../db/connection';
import { Profiler, sqlKey } from './profile';

describe('the speedometer (2026-12-13)', () => {
  it('groups statements by their text and times every run, get and all', () => {
    const p = new Profiler();
    const db = p.wrapDb(openMemoryDatabase());
    db.prepare('CREATE TABLE t (x INTEGER)').run();
    for (let i = 0; i < 5; i++) db.prepare('INSERT INTO t (x)\n   VALUES (?)').run(i);
    expect(db.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 5 });
    const s = p.snapshot();
    expect(s.sql.find((r) => r.key === 'INSERT INTO t (x) VALUES (?)')?.calls).toBe(5);
    expect(s.sql.some((r) => r.key.startsWith('SELECT count'))).toBe(true);
  });

  it('times jobs and requests, sync or async, and keeps a failure counted', async () => {
    const p = new Profiler();
    await p.time('jobs', 'a', async () => new Promise((r) => setTimeout(r, 15)));
    await expect(p.time('ipc', 'b', () => { throw new Error('x'); })).rejects.toThrow('x');
    const s = p.snapshot();
    expect(s.jobs[0]).toMatchObject({ key: 'a', calls: 1 });
    expect(s.jobs[0]!.totalMs).toBeGreaterThanOrEqual(10);
    expect(s.ipc[0]).toMatchObject({ key: 'b', calls: 1 });
  });

  it('folds whitespace in a statement key', () => {
    expect(sqlKey('  SELECT 1\n\t FROM  x ')).toBe('SELECT 1 FROM x');
  });
});
