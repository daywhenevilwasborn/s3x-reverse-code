import type { SignalSource } from '@shared/domain';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { placeholders } from '@main/db/util';
import { ru } from '@renderer/i18n/ru';
import type { Signal } from './contract';
import type { InboundEvent } from './inbound';

interface SignalRow {
  id: number;
  source: SignalSource;
  external_id: string | null;
  type: string;
  title: string;
  body: string;
  url: string | null;
  ts: string;
  received_at: string;
  read: number;
}

const toSignal = (r: SignalRow): Signal => ({
  id: r.id,
  source: r.source,
  externalId: r.external_id,
  type: r.type,
  title: r.title,
  body: r.body,
  url: r.url,
  ts: r.ts,
  receivedAt: r.received_at,
  read: r.read === 1,
});

export interface FeedState {
  lastPollAt: string | null;
  lastError: string | null;
  lastReceived: number;
}

const FEED_STATE_KEY = 'signals.feed';

type Deps = Pick<AppContext, 'db' | 'clock' | 'activity' | 'events' | 'notifier' | 'settings' | 'state'>;

export class SignalsService {
  constructor(private readonly deps: Deps) {}

  private get db() {
    return this.deps.db;
  }

  /** Stores new events (duplicates by source+id are ignored), then notifies once. Returns stored signals. */
  ingest(source: SignalSource, events: readonly InboundEvent[]): Signal[] {
    const receivedAt = nowIso(this.deps.clock);
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO signals (source, external_id, type, title, body, url, ts, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const ids: number[] = [];
    this.db.transaction(() => {
      for (const e of events) {
        const info = insert.run(source, e.externalId, e.type, e.title, e.body, e.url, e.ts, receivedAt);
        if (info.changes > 0) ids.push(Number(info.lastInsertRowid));
      }
    })();
    if (ids.length === 0) return [];
    const stored = (this.db.prepare(`SELECT * FROM signals WHERE id IN (${placeholders(ids.length)}) ORDER BY id`).all(...ids) as SignalRow[]).map(toSignal);

    if (stored.length === 1) this.deps.activity.add('signals', 'signal.received', { title: stored[0]!.title, source }, stored[0]!.id);
    else this.deps.activity.add('signals', 'signals.batch', { count: stored.length, source });

    const prefs = this.deps.settings.section('notifications');
    if (prefs.enabled && prefs.signals) {
      const toast = stored.length === 1 ? ru.toasts.signal(stored[0]!.title) : ru.toasts.signals(stored.length);
      this.deps.notifier.show({ ...toast, kind: 'signals', target: { screen: 'signals', tab: 'inbox' } });
    }
    this.deps.events.emit({ type: 'signals:received', count: stored.length });
    this.deps.events.emit({ type: 'data:changed', namespace: 'signals' });
    return stored;
  }

  list(filter: { unreadOnly: boolean; source?: SignalSource | undefined; limit: number }): { items: Signal[]; unread: number } {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.unreadOnly) where.push('read = 0');
    if (filter.source) {
      where.push('source = ?');
      params.push(filter.source);
    }
    const rows = this.db
      .prepare(`SELECT * FROM signals ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY read, received_at DESC, id DESC LIMIT ?`)
      .all(...params, filter.limit) as SignalRow[];
    return { items: rows.map(toSignal), unread: this.unreadCount() };
  }

  unreadCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM signals WHERE read = 0').get() as { n: number }).n;
  }

  markRead(ids: readonly number[] | 'all'): number {
    if (ids === 'all') return this.db.prepare('UPDATE signals SET read = 1 WHERE read = 0').run().changes;
    return this.db.prepare(`UPDATE signals SET read = 1 WHERE read = 0 AND id IN (${placeholders(ids.length)})`).run(...ids).changes;
  }

  remove(id: number): void {
    if (this.db.prepare('DELETE FROM signals WHERE id = ?').run(id).changes === 0) throw new DeskError('NOT_FOUND', `signal #${id} not found`);
  }

  clearRead(): number {
    return this.db.prepare('DELETE FROM signals WHERE read = 1').run().changes;
  }

  feedState(): FeedState {
    try {
      const raw = this.deps.state.get(FEED_STATE_KEY);
      if (raw) return { lastPollAt: null, lastError: null, lastReceived: 0, ...(JSON.parse(raw) as Partial<FeedState>) };
    } catch {
      // ignore broken state
    }
    return { lastPollAt: null, lastError: null, lastReceived: 0 };
  }

  setFeedState(state: FeedState): void {
    this.deps.state.set(FEED_STATE_KEY, JSON.stringify(state));
  }
}
