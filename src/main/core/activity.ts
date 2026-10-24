import type { ActivityEntry } from '@shared/types';
import type { Db } from '../db/connection';
import { nowIso, type Clock } from './clock';
import type { EventBus } from './events';

type Params = ActivityEntry['params'];

interface Row {
  id: number;
  at: string;
  module: string;
  kind: string;
  params: string;
  ref_id: number | null;
}

/** Log-style activity feed. Stores `kind` + params; the UI renders the text (i18n stays in ru.ts). */
export class ActivityLog {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly events: EventBus,
  ) {}

  add(module: string, kind: string, params: Params = {}, refId: number | null = null): void {
    this.db
      .prepare('INSERT INTO activity (at, module, kind, params, ref_id) VALUES (?, ?, ?, ?, ?)')
      .run(nowIso(this.clock), module, kind, JSON.stringify(params), refId);
    this.events.emit({ type: 'data:changed', namespace: 'activity' });
    this.events.emit({ type: 'activity:added', module, kind, refId, params });
  }

  list(limit = 50, beforeId?: number): ActivityEntry[] {
    const rows = (
      beforeId
        ? this.db.prepare('SELECT * FROM activity WHERE id < ? ORDER BY id DESC LIMIT ?').all(beforeId, limit)
        : this.db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT ?').all(limit)
    ) as Row[];
    return rows.map((row) => ({
      id: row.id,
      at: row.at,
      module: row.module,
      kind: row.kind,
      params: safeParams(row.params),
      refId: row.ref_id,
    }));
  }

  /** Keeps the newest `keep` entries. */
  prune(keep = 5000): number {
    return this.db.prepare('DELETE FROM activity WHERE id NOT IN (SELECT id FROM activity ORDER BY id DESC LIMIT ?)').run(keep).changes;
  }
}

function safeParams(text: string): Params {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Params) : {};
  } catch {
    return {};
  }
}
