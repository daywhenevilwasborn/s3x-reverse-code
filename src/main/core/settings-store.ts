import { DeskError, zodIssues } from '@shared/ipc';
import { deepMerge, SECTION_SCHEMAS, SETTINGS_SECTIONS, type Settings, type SettingsSection } from '@shared/settings';
import type { Db } from '../db/connection';
import { nowIso, type Clock } from './clock';
import type { EventBus } from './events';

/** Typed settings over the `settings` table (one JSON row per section, parsed with defaults). */
export class SettingsStore {
  private cache: Settings | null = null;

  constructor(
    private readonly db: Db,
    private readonly events: EventBus,
    private readonly clock: Clock,
  ) {}

  get(): Settings {
    if (this.cache) return this.cache;
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    const raw = new Map<string, unknown>();
    for (const row of rows) {
      try {
        raw.set(row.key, JSON.parse(row.value));
      } catch {
        // a corrupted row falls back to defaults for that section only
      }
    }
    const result: Record<string, unknown> = {};
    for (const section of SETTINGS_SECTIONS) {
      const schema = SECTION_SCHEMAS[section];
      const parsed = schema.safeParse(raw.get(section) ?? {});
      result[section] = parsed.success ? parsed.data : schema.parse({});
    }
    this.cache = result as Settings;
    return this.cache;
  }

  section<K extends SettingsSection>(section: K): Settings[K] {
    return this.get()[section];
  }

  /** Deep-merges `patch` into the section, validates the result and persists it. */
  update<K extends SettingsSection>(section: K, patch: unknown): Settings[K] {
    const schema = SECTION_SCHEMAS[section];
    const merged = deepMerge(this.section(section), patch);
    const parsed = schema.safeParse(merged);
    if (!parsed.success) {
      throw new DeskError(
        'VALIDATION',
        'invalid settings',
        zodIssues(parsed.error).map((issue) => ({ ...issue, path: issue.path ? `${section}.${issue.path}` : section })),
      );
    }
    this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(section, JSON.stringify(parsed.data), nowIso(this.clock));
    this.cache = null;
    this.events.publish('settings:changed', { section });
    return parsed.data as Settings[K];
  }
}
