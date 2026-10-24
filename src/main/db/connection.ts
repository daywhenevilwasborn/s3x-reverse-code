import Database from 'better-sqlite3';

export type Db = Database.Database;

export interface OpenOptions {
  readonly?: boolean;
}

/** Opens the app database with the pragmas every connection must have. */
export function openDatabase(file: string, options: OpenOptions = {}): Db {
  const readonly = options.readonly === true;
  const db = new Database(file, { readonly, fileMustExist: readonly });
  if (!readonly) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

/** In-memory database for tests and the eval harness. */
export function openMemoryDatabase(): Db {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  return db;
}

/** Converts a JS boolean to SQLite's 0/1 (better-sqlite3 refuses to bind booleans). */
export const bool = (value: boolean): 0 | 1 => (value ? 1 : 0);

export const lastId = (info: Database.RunResult): number => Number(info.lastInsertRowid);
