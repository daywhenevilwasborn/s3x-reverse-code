import type { DeskEvent } from '@shared/events';
import type { SecretKey } from '@shared/secrets';
import type { SettingsSection } from '@shared/settings';

/** Events inside the main process (never sent to the renderer). */
export interface InternalEvents {
  'settings:changed': { section: SettingsSection };
  'secrets:changed': { key: SecretKey };
}

type Listener<T> = (payload: T) => void;

/**
 * Two channels in one place: `emit` forwards `DeskEvent`s to renderer sinks (webContents),
 * `publish`/`on` is an internal pub/sub used e.g. to restart the feed poller after a settings change.
 */
export class EventBus {
  private readonly sinks = new Set<(event: DeskEvent) => void>();
  private readonly listeners = new Map<keyof InternalEvents, Set<Listener<never>>>();

  addSink(sink: (event: DeskEvent) => void): () => void {
    this.sinks.add(sink);
    return () => this.sinks.delete(sink);
  }

  emit(event: DeskEvent): void {
    for (const sink of this.sinks) {
      try {
        sink(event);
      } catch {
        // a destroyed window must not break the caller
      }
    }
  }

  on<K extends keyof InternalEvents>(name: K, listener: Listener<InternalEvents[K]>): () => void {
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set();
      this.listeners.set(name, set);
    }
    set.add(listener as Listener<never>);
    return () => set.delete(listener as Listener<never>);
  }

  publish<K extends keyof InternalEvents>(name: K, payload: InternalEvents[K]): void {
    for (const listener of this.listeners.get(name) ?? []) (listener as Listener<InternalEvents[K]>)(payload);
  }
}
