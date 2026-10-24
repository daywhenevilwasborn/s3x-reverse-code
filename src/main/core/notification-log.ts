import type { Db } from '../db/connection';
import { nowIso, type Clock } from './clock';

/** Remembers which reminder keys already produced a toast, so each fires once. */
export class NotificationLog {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Returns true if the key was not seen before (and records it). */
  claim(key: string): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO notification_log (key, fired_at) VALUES (?, ?)').run(key, nowIso(this.clock)).changes > 0;
  }

  prune(olderThanDays = 60): number {
    const cutoff = new Date(this.clock.now().getTime() - olderThanDays * 86_400_000).toISOString();
    return this.db.prepare('DELETE FROM notification_log WHERE fired_at < ?').run(cutoff).changes;
  }
}
