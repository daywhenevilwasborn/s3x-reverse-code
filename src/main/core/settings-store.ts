import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { DeskError, zodIssues } from '@shared/ipc';
import { deepMerge, DEVICE_KEYS, SECTION_SCHEMAS, SETTINGS_SECTIONS, type Settings, type SettingsSection } from '@shared/settings';
import type { Db } from '../db/connection';
import { nowIso, type Clock } from './clock';
import type { EventBus } from './events';

/**
 * Where this computer keeps its own settings in the shared mode (see `DEVICE_KEYS`).
 * `inherit`: the first computer takes its current values from the database once (they were its own until now);
 * a second computer starts from the defaults, so it never gets someone else's folders.
 */
export interface DeviceSettings {
  file: string;
  inherit: boolean;
}

type Raw = Record<string, Record<string, unknown>>;

function deviceKeys(section: SettingsSection): '*' | readonly string[] | null {
  return DEVICE_KEYS[section] ?? null;
}

/** The part of a section value that belongs to the computer. */
function pickDevice(section: SettingsSection, value: Record<string, unknown>): Record<string, unknown> | null {
  const keys = deviceKeys(section);
  if (!keys) return null;
  if (keys === '*') return { ...value };
  const out: Record<string, unknown> = {};
  for (const k of keys) if (k in value) out[k] = value[k];
  return out;
}

/** The part of a section value that is shared with the team. */
function dropDevice(section: SettingsSection, value: Record<string, unknown>): Record<string, unknown> | null {
  const keys = deviceKeys(section);
  if (!keys) return value;
  if (keys === '*') return null;
  const out = { ...value };
  for (const k of keys) delete out[k];
  return out;
}

/** Typed settings over the `settings` table (one JSON row per section, parsed with defaults). */
export class SettingsStore {
  private cache: Settings | null = null;

  constructor(
    private readonly db: Db,
    private readonly events: EventBus,
    private readonly clock: Clock,
    private readonly device: DeviceSettings | null = null,
  ) {}

  /** Someone else changed the shared settings (seen after a sync): read them again. */
  invalidate(): void {
    this.cache = null;
  }

  private readDevice(): Raw | null {
    if (!this.device) return null;
    if (!existsSync(this.device.file)) return null;
    try {
      return JSON.parse(readFileSync(this.device.file, 'utf8')) as Raw;
    } catch {
      return {};
    }
  }

  private writeDevice(raw: Raw): void {
    if (!this.device) return;
    const tmp = `${this.device.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(raw, null, 2));
    renameSync(tmp, this.device.file);
  }

  get(): Settings {
    if (this.cache) return this.cache;
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    const raw = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      try {
        raw.set(row.key, JSON.parse(row.value) as Record<string, unknown>);
      } catch {
        // a corrupted row falls back to defaults for that section only
      }
    }
    let local = this.readDevice();
    if (this.device && local === null) {
      // the first start in the shared mode: the computer's own part is set up once
      local = {};
      if (this.device.inherit) {
        for (const section of SETTINGS_SECTIONS) {
          const mine = pickDevice(section, raw.get(section) ?? {});
          if (mine && Object.keys(mine).length) local[section] = mine;
        }
      }
      this.writeDevice(local);
    }
    const result: Record<string, unknown> = {};
    for (const section of SETTINGS_SECTIONS) {
      const schema = SECTION_SCHEMAS[section];
      let value: Record<string, unknown> = raw.get(section) ?? {};
      if (local) {
        // the shared row never decides this computer's own keys, even if an old version wrote them there
        value = { ...(dropDevice(section, value) ?? {}), ...(local[section] ?? {}) };
      }
      const parsed = schema.safeParse(value);
      result[section] = parsed.success ? parsed.data : schema.parse({});
    }
    this.cache = result as Settings;
    return this.cache;
  }

  section<K extends SettingsSection>(section: K): Settings[K] {
    return this.get()[section];
  }

  /** Deep-merges `patch` into the section, validates the result and persists it (shared part and own part). */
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
    const value = parsed.data as Record<string, unknown>;
    const shared = this.device ? dropDevice(section, value) : value;
    if (shared) {
      this.db
        .prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(section, JSON.stringify(shared), nowIso(this.clock));
    }
    if (this.device) {
      const mine = pickDevice(section, value);
      if (mine) {
        const local = this.readDevice() ?? {};
        local[section] = mine;
        this.writeDevice(local);
      }
    }
    this.cache = null;
    this.events.publish('settings:changed', { section });
    return parsed.data as Settings[K];
  }
}
