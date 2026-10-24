import { DeskError } from '@shared/ipc';
import type { Db } from './connection';

export type SqlParams = Record<string, unknown> | readonly unknown[];

/**
 * Read-only access used by the assistant tool layer. Besides running on a separate read-only
 * connection in the app, every statement is checked with SQLite's own `sqlite3_stmt_readonly`
 * (better-sqlite3 `statement.readonly`), so a tool can never mutate data even by mistake.
 */
export interface ReadOnlyDb {
  all<T>(sql: string, params?: SqlParams): T[];
  get<T>(sql: string, params?: SqlParams): T | undefined;
}

export function readOnlyView(db: Db): ReadOnlyDb {
  const prepare = (sql: string) => {
    const statement = db.prepare(sql);
    if (!statement.reader || !statement.readonly) {
      throw new DeskError('FORBIDDEN', 'only read-only statements are allowed here');
    }
    return statement;
  };
  const bind = (params: SqlParams | undefined): unknown[] =>
    params === undefined ? [] : Array.isArray(params) ? [...params] : [params];
  return {
    all: <T>(sql: string, params?: SqlParams) => prepare(sql).all(...bind(params)) as T[],
    get: <T>(sql: string, params?: SqlParams) => prepare(sql).get(...bind(params)) as T | undefined,
  };
}
