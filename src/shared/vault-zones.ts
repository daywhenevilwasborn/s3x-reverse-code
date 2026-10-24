/**
 * Vault zones: which part of the user's Markdown vault the system may touch. Pure, no fs.
 *
 *   closed  yours. Never listed, read, graphed, searched or sent to the assistant. This is the default for everything.
 *   shared  visible: the graph, search and links use it. Changed only by an explicit Save from the owner.
 *   system  the system's own folder: it may create notes here (drafts, reports); the owner reads them like any note.
 *
 * Only folders named in the settings open up; the order of precedence is: `closed` list > note frontmatter
 * `reverse: private` > `system` folder > `shared` list > closed.
 */
export type VaultZone = 'closed' | 'shared' | 'system';

export interface ZoneConfig {
  /** folders (relative, `/`) readable by the system; `.` is the whole vault */
  shared: readonly string[];
  /** folders inside a shared one that stay closed */
  closed: readonly string[];
  /** the system's own folder (created on first write); empty = the system may not write at all */
  system: string;
}

export const DEFAULT_SYSTEM_FOLDER = 'REVERSE';

/** `\Foo\Bar/` → `Foo/Bar`; `.` and empty stay `.`/``. */
export function normalizeFolder(value: string): string {
  const v = value.trim().replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');
  return v;
}

export function inFolder(rel: string, folder: string): boolean {
  if (folder === '.') return true;
  if (folder === '') return false;
  return rel === folder || rel.startsWith(`${folder}/`);
}

const PRIVATE_MARKS = new Set(['private', 'closed', 'mine', 'no', 'false', 'hidden']);

/** True when a note's own frontmatter asks to stay closed (`reverse: private`). */
export function frontmatterClosed(frontmatter: Record<string, string | string[]>): boolean {
  const value = frontmatter['reverse'];
  const text = Array.isArray(value) ? value[0] : value;
  return typeof text === 'string' && PRIVATE_MARKS.has(text.trim().toLowerCase());
}

export function zoneOf(rel: string, cfg: ZoneConfig, frontmatter?: Record<string, string | string[]>): VaultZone {
  if (cfg.closed.some((f) => inFolder(rel, normalizeFolder(f)))) return 'closed';
  if (frontmatter && frontmatterClosed(frontmatter)) return 'closed';
  const system = normalizeFolder(cfg.system);
  if (system && system !== '.' && inFolder(rel, system)) return 'system';
  if (cfg.shared.some((f) => inFolder(rel, normalizeFolder(f)))) return 'shared';
  return 'closed';
}

/**
 * Can a folder (relative) hold anything that is not closed? Lets the scan skip whole closed branches
 * without reading a single file in them.
 */
export function folderMayOpen(dirRel: string, cfg: ZoneConfig): boolean {
  if (cfg.closed.some((f) => normalizeFolder(f) !== '' && inFolder(dirRel, normalizeFolder(f)))) return false;
  const open = [...cfg.shared.map(normalizeFolder), normalizeFolder(cfg.system)].filter((f) => f !== '');
  return open.some((f) => f === '.' || inFolder(dirRel, f) || inFolder(f, dirRel));
}

/** Can the system create/modify a note at this path? Only inside its own folder. */
export function systemMayWrite(rel: string, cfg: ZoneConfig): boolean {
  return zoneOf(rel, cfg) === 'system';
}
