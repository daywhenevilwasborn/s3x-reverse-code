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

/**
 * better-sqlite3 asks SQLite itself (`sqlite3_stmt_readonly`); libsql does not expose that flag, so for it the
 * statement must be one SELECT (or WITH … SELECT) with no writing keyword anywhere and nothing after it.
 */
function isReadOnly(statement: { readonly?: boolean }, sql: string): boolean {
  if (typeof statement.readonly === 'boolean') return statement.readonly;
  const text = sql
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .trim()
    .replace(/;\s*$/, '');
  if (text.includes(';')) return false;
  if (!/^(select|with)\b/i.test(text)) return false;
  return !/\b(insert|update|delete|replace|create|drop|alter|attach|detach|pragma|vacuum|reindex|analyze)\b/i.test(text);
}

export function readOnlyView(db: Db): ReadOnlyDb {
  const prepare = (sql: string) => {
    const statement = db.prepare(sql);
    if (!statement.reader || !isReadOnly(statement, sql)) {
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
