import Database from 'better-sqlite3';
import { createRequire } from 'node:module';

export type Db = Database.Database;

export interface OpenOptions {
  readonly?: boolean;
}

/**
 * A shared database: a local copy of a remote libSQL (Turso) database. Reads are served by the local file; writes go
 * to the remote primary, so every computer of the team sees the same data.
 */
export interface SyncOptions {
  /** libsql://<db>.turso.io */
  url: string;
  /** the database token; never logged */
  authToken: string;
  /** seconds between background pulls of other people's changes (0 = only on demand) */
  periodSec?: number;
}

const load = createRequire(import.meta.url);

/**
 * The engine under `Db`. better-sqlite3 is the local default; `libsql` has the same API and adds the shared mode.
 * DESK_DB_DRIVER=libsql switches the local engine too (the tests run on both, so the two stay interchangeable).
 */
export function driverName(): 'better-sqlite3' | 'libsql' {
  return process.env['DESK_DB_DRIVER'] === 'libsql' ? 'libsql' : 'better-sqlite3';
}

type Ctor = new (file: string, options?: Record<string, unknown>) => Db;
let libsqlCtor: Ctor | null = null;
function libsql(): Ctor {
  if (!libsqlCtor) libsqlCtor = load('libsql') as Ctor;
  return libsqlCtor;
}

function engine(): Ctor {
  return driverName() === 'libsql' ? libsql() : (Database as unknown as Ctor);
}

/**
 * libsql has `transaction()` but no nesting, while our services call each other inside transactions (better-sqlite3
 * turns an inner one into a savepoint). Same behaviour here: the outer call is BEGIN … COMMIT, inner ones are savepoints.
 */
function withNestedTransactions<T extends Db>(db: T): T {
  // only libsql needs it: its statements carry a native `stmt`, better-sqlite3 ones do not
  if (!('stmt' in (db.prepare('SELECT 1') as object))) return db;
  // libsql adds a timing field to rows read with get(): it must not travel into answers, screens or JSON
  const prepare = db.prepare.bind(db);
  const patched = (sql: string) => {
    const st = prepare(sql);
    const get = st.get.bind(st) as (...a: unknown[]) => unknown;
    (st as unknown as { get: (...a: unknown[]) => unknown }).get = (...a: unknown[]) => {
      const row = get(...a);
      if (row && typeof row === 'object' && '_metadata' in row) delete (row as Record<string, unknown>)['_metadata'];
      return row;
    };
    return st;
  };
  Object.defineProperty(db, 'prepare', { value: patched, configurable: true, writable: true });
  let depth = 0;
  let n = 0;
  const run = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
    if (depth === 0) {
      db.exec('BEGIN');
      depth += 1;
      try {
        const out = fn(...args);
        db.exec('COMMIT');
        return out;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // the engine already rolled back
        }
        throw error;
      } finally {
        depth -= 1;
      }
    }
    const sp = `sp_${(n += 1)}`;
    db.exec(`SAVEPOINT ${sp}`);
    depth += 1;
    try {
      const out = fn(...args);
      db.exec(`RELEASE ${sp}`);
      return out;
    } catch (error) {
      db.exec(`ROLLBACK TO ${sp}`);
      db.exec(`RELEASE ${sp}`);
      throw error;
    } finally {
      depth -= 1;
    }
  };
  const tx = (<A extends unknown[], R>(fn: (...args: A) => R) => {
    const f = run(fn) as ((...args: A) => R) & { deferred: typeof f; immediate: typeof f; exclusive: typeof f; default: typeof f };
    f.deferred = f.immediate = f.exclusive = f.default = f;
    return f;
  }) as unknown as Db['transaction'];
  Object.defineProperty(db, 'transaction', { value: tx, configurable: true, writable: true });
  try {
    Object.defineProperty(db, 'inTransaction', { get: () => depth > 0, configurable: true });
  } catch {
    // the engine keeps its own read-only flag: nothing reads it in our code
  }
  return db;
}

/** Opens the app database with the pragmas every connection must have. */
export function openDatabase(file: string, options: OpenOptions = {}): Db {
  const readonly = options.readonly === true;
  const Ctor = engine();
  const db = new Ctor(file, { readonly, fileMustExist: readonly });
  if (!readonly) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return withNestedTransactions(db);
}

/**
 * Opens the shared database: `file` is this computer's replica, kept in step with the remote one.
 * The first call pulls everything; later pulls run in the background every `periodSec`.
 */
export function openSyncedDatabase(file: string, sync: SyncOptions): Db & { sync(): unknown } {
  const Ctor = libsql();
  const db = new Ctor(file, { syncUrl: sync.url, authToken: sync.authToken, ...(sync.periodSec ? { syncPeriod: sync.periodSec } : {}) }) as Db & { sync(): unknown };
  db.sync();
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return withNestedTransactions(db);
}

/** In-memory database for tests and the eval harness. */
export function openMemoryDatabase(): Db {
  const Ctor = engine();
  const db = new Ctor(':memory:');
  db.pragma('foreign_keys = ON');
  return withNestedTransactions(db);
}

/** Converts a JS boolean to SQLite's 0/1 (better-sqlite3 refuses to bind booleans). */
export const bool = (value: boolean): 0 | 1 => (value ? 1 : 0);

export const lastId = (info: Database.RunResult): number => Number(info.lastInsertRowid);
