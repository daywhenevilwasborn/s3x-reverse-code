import type { Db } from '../db/connection';
import type { AppState } from './state';

const TABLE_RE = /^[a-z][a-z0-9_]*$/;

/** Remembers rows created by "Load demo data" so that "Remove demo data" can delete exactly them. */
export class DemoRegistry {
  constructor(
    private readonly db: Db,
    private readonly state: AppState,
  ) {}

  track(table: string, id: number): void {
    if (!TABLE_RE.test(table)) throw new Error(`invalid table name ${table}`);
    this.db.prepare('INSERT OR IGNORE INTO demo_records (table_name, row_id) VALUES (?, ?)').run(table, id);
  }

  isLoaded(): boolean {
    return this.state.get('demo.loaded') === '1';
  }

  markLoaded(loaded: boolean): void {
    if (loaded) this.state.set('demo.loaded', '1');
    else this.state.delete('demo.loaded');
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM demo_records').get() as { n: number }).n;
  }

  /** Deletes tracked rows (children first: reverse insertion order) and clears the registry. */
  removeAll(): number {
    const rows = this.db.prepare('SELECT table_name, row_id FROM demo_records ORDER BY rowid DESC').all() as {
      table_name: string;
      row_id: number;
    }[];
    const existing = new Set(
      (this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name),
    );
    let removed = 0;
    this.db.transaction(() => {
      for (const row of rows) {
        if (!TABLE_RE.test(row.table_name) || !existing.has(row.table_name)) continue;
        // a table keyed by text (pulse_lab: the strategy's id) is tracked by its rowid
        removed += this.db.prepare(`DELETE FROM ${row.table_name} WHERE id = ? OR (rowid = ? AND typeof(id) = 'text')`).run(row.row_id, row.row_id).changes;
      }
      this.db.prepare('DELETE FROM demo_records').run();
    })();
    this.markLoaded(false);
    return removed;
  }
}
