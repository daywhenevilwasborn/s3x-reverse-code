import type { Db } from './connection';

/** True when a table exists (used for soft dependencies between modules). */
export function hasTable(db: Db, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

/** Unicode-aware lower-casing for the `search_text` columns (SQLite LIKE only folds ASCII). */
export function searchText(...parts: (string | null | undefined)[]): string {
  return parts
    .filter((p): p is string => !!p)
    .join(' ')
    .toLocaleLowerCase('ru-RU');
}

/** `%query%` for `LIKE ? ESCAPE '\'` with the query's own wildcards escaped. */
export function likePattern(query: string): string {
  return `%${query.toLocaleLowerCase('ru-RU').replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

export const placeholders = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

/** Drops keys whose value is `undefined` (patches coming over IPC may carry them). */
export function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
