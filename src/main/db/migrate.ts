import type { Db } from './connection';

/**
 * Versioned plain-SQL migrations.
 *
 * Every module (and the core) owns a `migrations/NNN_name.sql` folder. Versions are tracked per
 * module in `schema_version(module, version)`, so modules can be added or removed independently.
 * Migrations are applied in registry order, each one inside its own transaction.
 */
export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export interface MigrationSet {
  readonly module: string;
  readonly migrations: readonly Migration[];
}

export interface AppliedMigration {
  module: string;
  version: number;
  name: string;
}

const FILE_RE = /(?:^|[\\/])(\d{3,})_([a-z0-9][a-z0-9_-]*)\.sql$/i;

/** Turns `import.meta.glob('./migrations/*.sql', { query: '?raw', import: 'default', eager: true })` into migrations. */
export function migrationsFromFiles(files: Record<string, string>): Migration[] {
  const list = Object.entries(files)
    .map(([path, sql]) => {
      const m = FILE_RE.exec(path);
      if (!m) throw new Error(`migration file name must look like 001_name.sql: ${path}`);
      return { version: Number(m[1]), name: m[2]!, sql };
    })
    .sort((a, b) => a.version - b.version);
  list.forEach((migration, idx) => {
    if (migration.version !== idx + 1) {
      throw new Error(`migrations must be numbered 001..N without gaps or duplicates (found ${migration.version} at position ${idx + 1})`);
    }
  });
  return list;
}

export const SCHEMA_VERSION_DDL = `
CREATE TABLE IF NOT EXISTS schema_version (
  module     TEXT    NOT NULL,
  version    INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  applied_at TEXT    NOT NULL,
  PRIMARY KEY (module, version)
)`;

export function currentVersion(db: Db, module: string): number {
  const row = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_version WHERE module = ?').get(module) as { v: number };
  return row.v;
}

/**
 * `beforeApply` runs once, right before the first pending migration, and only for a database that already holds data
 * (a first start has nothing to protect): the place for a safety copy.
 */
export function runMigrations(db: Db, sets: readonly MigrationSet[], nowIso: () => string = () => new Date().toISOString(), beforeApply?: () => void): AppliedMigration[] {
  db.exec(SCHEMA_VERSION_DDL);
  if (beforeApply) {
    const hasData = sets.some((set) => currentVersion(db, set.module) > 0);
    const pending = sets.some((set) => set.migrations.some((m) => m.version > currentVersion(db, set.module)));
    if (hasData && pending) beforeApply();
  }
  const applied: AppliedMigration[] = [];
  const record = db.prepare('INSERT INTO schema_version (module, version, name, applied_at) VALUES (?, ?, ?, ?)');

  for (const set of sets) {
    const current = currentVersion(db, set.module);
    const known = set.migrations.at(-1)?.version ?? 0;
    if (current > known) {
      throw new Error(`database schema of "${set.module}" is v${current} but this build knows only v${known}; refusing to run an older app on newer data`);
    }
    for (const migration of set.migrations) {
      if (migration.version <= current) continue;
      db.transaction(() => {
        db.exec(migration.sql);
        record.run(set.module, migration.version, migration.name, nowIso());
      })();
      applied.push({ module: set.module, version: migration.version, name: migration.name });
    }
  }
  return applied;
}

export function schemaVersions(db: Db): Record<string, number> {
  const rows = db.prepare('SELECT module, MAX(version) AS v FROM schema_version GROUP BY module').all() as { module: string; v: number }[];
  return Object.fromEntries(rows.map((r) => [r.module, r.v]));
}
