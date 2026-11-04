import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import type { Db } from '../db/connection';
import type { Clock } from './clock';

/**
 * How this computer takes part in REVERSE. Kept in `team.json` next to the database, never in the database itself:
 * it decides which database to open.
 *
 *  solo   — one computer, its own local database (as it always was)
 *  shared — the team database (Turso); this file's copy is a replica kept in step
 *
 *  main   — sends the mail, runs the daily routines, runs the agents that belong to nobody in particular
 *  member — works with the same data and runs only its own agents; never sends mail by itself
 */
export const TeamSchema = z.object({
  mode: z.enum(['solo', 'shared']).default('solo'),
  role: z.enum(['main', 'member']).default('main'),
  /** short name of the person at this computer, e.g. "lelouch"; agents of this member run here */
  member: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_-]{0,24}$/)
    .default(''),
  /** libsql://<db>.turso.io */
  url: z
    .string()
    .trim()
    .refine((v) => v === '' || /^libsql:\/\/[a-z0-9.-]+$/i.test(v), { message: 'libsqlUrl' })
    .default(''),
});
export type Team = z.infer<typeof TeamSchema>;

export const SOLO: Team = TeamSchema.parse({});
/** the database token lives in the encrypted secret store under this key */
export const TEAM_TOKEN_SECRET = 'team.dbToken';

export function readTeam(file: string): Team {
  if (!existsSync(file)) return SOLO;
  try {
    const parsed = TeamSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : SOLO;
  } catch {
    return SOLO;
  }
}

export function writeTeam(file: string, team: Team): Team {
  const valid = TeamSchema.parse(team);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(valid, null, 2));
  renameSync(tmp, file);
  return valid;
}

/** Does this computer run the given agent? (owner '' = the main computer's) */
export function runsAgent(team: Team, owner: string): boolean {
  if (team.mode === 'solo') return true;
  if (owner === '') return team.role === 'main';
  return owner === team.member;
}

/** Only the main computer sends anything outside (mail) and creates the daily routine tasks. */
export const sendsOutside = (team: Team): boolean => team.mode === 'solo' || team.role === 'main';

// ───────── versions ─────────

/** 0.2.120 > 0.2.99; non-numeric parts count as 0 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/**
 * The version guard of the shared database. The newest app that opens it raises `min_app_version` to itself; an
 * older one is told to update and may not write, because its idea of the tables can be out of date.
 * Returns the version that is required when this app is too old, otherwise null.
 */
export function guardVersion(db: Db, version: string, clock: Clock): string | null {
  const row = db.prepare("SELECT value FROM team_meta WHERE key = 'min_app_version'").get() as { value: string } | undefined;
  const min = row?.value ?? '0';
  if (compareVersions(version, min) < 0) return min;
  if (compareVersions(version, min) > 0) {
    db.prepare("INSERT INTO team_meta (key, value) VALUES ('min_app_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(version);
    db.prepare("INSERT INTO team_meta (key, value) VALUES ('min_app_version_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(clock.now().toISOString());
  }
  return null;
}

/** This computer says it is here (every half minute); the team screen shows who is online and with which version. */
export function heartbeat(db: Db, team: Team, version: string, clock: Clock): void {
  if (team.mode !== 'shared' || !team.member) return;
  db.prepare(
    'INSERT INTO team_presence (member, role, version, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (member) DO UPDATE SET role = excluded.role, version = excluded.version, seen_at = excluded.seen_at',
  ).run(team.member, team.role, version, clock.now().toISOString());
}

/** The newest version announced in the shared database (by the build that published it). */
export function latestRelease(db: Db): { version: string; summary: string } | null {
  const rows = db.prepare('SELECT version, summary FROM app_release').all() as { version: string; summary: string }[];
  let best: { version: string; summary: string } | null = null;
  for (const r of rows) if (!best || compareVersions(r.version, best.version) > 0) best = r;
  return best;
}
