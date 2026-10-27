import { describe, expect, it } from 'vitest';
import { openMemoryDatabase } from './connection';
import { runMigrations } from './migrate';

const set = (n: number) => [{ module: 'demo', migrations: Array.from({ length: n }, (_, i) => ({ version: i + 1, name: `step${i + 1}`, sql: `CREATE TABLE t${i + 1} (id INTEGER)` })) }];

describe('safety copy before migrations', () => {
  it('runs once before pending migrations on a database that has data, never on a first start or when nothing is pending', () => {
    const db = openMemoryDatabase();
    let calls = 0;
    runMigrations(db, set(1), undefined, () => (calls += 1));
    expect(calls).toBe(0); // first start: nothing to protect
    runMigrations(db, set(1), undefined, () => (calls += 1));
    expect(calls).toBe(0); // nothing pending
    runMigrations(db, set(3), undefined, () => (calls += 1));
    expect(calls).toBe(1); // two pending migrations, one copy
    db.close();
  });
});
