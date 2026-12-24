import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DeskError } from '@shared/ipc';
import { parseFrontmatter, parseNote } from '@shared/vault';
import { folderMayOpen, frontmatterClosed, normalizeFolder, zoneOf, type ZoneConfig } from '@shared/vault-zones';
import type { AppContext } from '@main/core/context';
import type { VaultFolder, VaultNoteMeta, VaultScan, VaultStatus } from './contract';

/** What a note's text was, in a few letters: an editor that only turned the line ends round has not changed it. */
export const noteStamp = (text: string): string => createHash('sha256').update(text.replace(/\r\n/g, '\n').trimEnd()).digest('hex').slice(0, 16);

export const MAX_NOTES = 5000;
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;
const SKIP = new Set(['node_modules']);

/**
 * The user's Markdown vault, split into zones (see `@shared/vault-zones`): only folders named in the
 * settings are visible at all; everything else is the owner's and is never listed, read or watched.
 * Paths from the renderer are always relative and are resolved against the vault root; anything that
 * would leave it (`..`, absolute paths, symlinks pointing outside) is refused. Writes: the owner's
 * explicit Save in an open zone (the previous file is kept as `<name>.md.bak`, a file changed on disk
 * since it was read is never overwritten silently) and the system's own notes in its own folder.
 */
export class VaultService {
  private cache = new Map<string, VaultNoteMeta>();
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  private watchedRoot = '';

  constructor(private readonly ctx: Pick<AppContext, 'settings' | 'events' | 'log'>) {}

  root(): string {
    return this.ctx.settings.section('reverse').vaultPath;
  }

  zones(): ZoneConfig {
    const s = this.ctx.settings.section('reverse');
    return { shared: s.vaultShared.map(normalizeFolder), closed: s.vaultClosed.map(normalizeFolder), system: normalizeFolder(s.vaultSystem) };
  }

  status(): VaultStatus {
    const path = this.root();
    return { path, exists: path !== '' && existsSync(path) && statSync(path).isDirectory(), systemFolder: this.zones().system };
  }

  /** Resolves a note path inside the vault, in an open zone, or throws. */
  safePath(rel: string): string {
    const root = this.root();
    if (!root || !this.status().exists) throw new DeskError('UNAVAILABLE', 'vault is not set');
    if (!rel || isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.includes('\\') || rel.split('/').includes('..') || !/\.md$/i.test(rel)) throw new DeskError('FORBIDDEN', 'not a note path');
    if (zoneOf(rel, this.zones()) === 'closed') throw new DeskError('FORBIDDEN', 'closed zone: this folder is not shared with the system');
    const full = resolve(root, rel);
    const rootReal = realpathSync(root);
    const base = existsSync(full) ? realpathSync(full) : join(realpathSync(resolve(full, '..')), full.slice(full.lastIndexOf(sep) + 1));
    const inside = relative(rootReal, base);
    if (inside.startsWith('..') || isAbsolute(inside)) throw new DeskError('FORBIDDEN', 'path leaves the vault');
    return full;
  }

  scan(): VaultScan {
    const root = this.root();
    if (!root || !this.status().exists) return { path: root, notes: [], truncated: false };
    const zones = this.zones();
    const notes: VaultNoteMeta[] = [];
    const seen = new Set<string>();
    let truncated = false;
    const walk = (dir: string, dirRel: string): void => {
      if (truncated) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
        const full = join(dir, entry.name);
        const rel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          // a closed branch is skipped without listing a single file in it
          if (folderMayOpen(rel, zones)) walk(full, rel);
        } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
          const zone = zoneOf(rel, zones);
          if (zone === 'closed') continue;
          if (notes.length >= MAX_NOTES) {
            truncated = true;
            return;
          }
          let stat;
          try {
            stat = statSync(full);
          } catch {
            continue;
          }
          if (stat.size > MAX_NOTE_BYTES) continue;
          seen.add(rel);
          const cached = this.cache.get(rel);
          if (cached && cached.mtimeMs === stat.mtimeMs && cached.zone === zone) {
            notes.push(cached);
            continue;
          }
          try {
            const parsed = parseNote(rel, readFileSync(full, 'utf8'));
            // `reverse: private` in a note's own frontmatter closes just that note
            if (frontmatterClosed(parsed.frontmatter)) continue;
            const meta: VaultNoteMeta = { ...parsed, mtimeMs: stat.mtimeMs, zone };
            this.cache.set(rel, meta);
            notes.push(meta);
          } catch {
            // unreadable file: skipped, the rest of the vault still loads
          }
        }
      }
    };
    walk(root, '');
    for (const key of this.cache.keys()) if (!seen.has(key)) this.cache.delete(key);
    return { path: root, notes, truncated };
  }

  /** The vault's folders (two levels) with their zone, for the picker. Names only: no file inside is read. */
  folders(): VaultFolder[] {
    const root = this.root();
    if (!root || !this.status().exists) return [];
    const zones = this.zones();
    const out: VaultFolder[] = [];
    const list = (dir: string): string[] => {
      try {
        return readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name))
          .map((e) => e.name)
          .sort((a, b) => a.localeCompare(b));
      } catch {
        return [];
      }
    };
    for (const top of list(root)) {
      out.push({ path: top, zone: zoneOf(`${top}/_.md`, zones), depth: 0 });
      for (const sub of list(join(root, top))) out.push({ path: `${top}/${sub}`, zone: zoneOf(`${top}/${sub}/_.md`, zones), depth: 1 });
    }
    return out;
  }

  read(rel: string): { path: string; content: string; mtimeMs: number } {
    const full = this.safePath(rel);
    if (!existsSync(full)) throw new DeskError('NOT_FOUND', 'note not found');
    const stat = statSync(full);
    if (stat.size > MAX_NOTE_BYTES) throw new DeskError('VALIDATION', 'note is larger than 2 MB');
    const content = readFileSync(full, 'utf8');
    if (frontmatterClosed(parseFrontmatter(content).data)) throw new DeskError('FORBIDDEN', 'closed note: reverse: private');
    return { path: rel, content, mtimeMs: stat.mtimeMs };
  }

  /** Explicit Save: keeps `<file>.bak`, refuses when the file changed on disk since `baseMtimeMs`. */
  write(rel: string, content: string, baseMtimeMs: number): { mtimeMs: number; backup: string } {
    const full = this.safePath(rel);
    if (!existsSync(full)) throw new DeskError('NOT_FOUND', 'note not found');
    if (Buffer.byteLength(content, 'utf8') > MAX_NOTE_BYTES) throw new DeskError('VALIDATION', 'note is larger than 2 MB');
    if (statSync(full).mtimeMs !== baseMtimeMs) throw new DeskError('CONFLICT', 'the note changed on disk since it was opened');
    if (frontmatterClosed(parseFrontmatter(readFileSync(full, 'utf8')).data)) throw new DeskError('FORBIDDEN', 'closed note: reverse: private');
    const backup = `${full}.bak`;
    copyFileSync(full, backup);
    const tmp = `${full}.s3x-tmp`;
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, full);
    this.cache.delete(rel);
    return { mtimeMs: statSync(full).mtimeMs, backup: `${rel}.bak` };
  }

  /**
   * A new note by the system. Only inside the system folder (created on first use) and never over an
   * existing file: a taken name gets `-2`, `-3`, … The owner sees it like any other note of the vault.
   */
  create(name: string, content: string): { path: string } {
    const root = this.root();
    if (!root || !this.status().exists) throw new DeskError('UNAVAILABLE', 'vault is not set');
    const folder = this.zones().system;
    if (!folder || folder === '.') throw new DeskError('FORBIDDEN', 'the system folder is not set: the system may not write to the vault');
    if (Buffer.byteLength(content, 'utf8') > MAX_NOTE_BYTES) throw new DeskError('VALIDATION', 'note is larger than 2 MB');
    // oxlint-disable-next-line eslint/no-control-regex -- control characters are not allowed in file names
    const stem = name.replace(/\.md$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 100);
    if (!stem) throw new DeskError('VALIDATION', 'empty note name');
    mkdirSync(join(root, ...folder.split('/')), { recursive: true });
    let rel = `${folder}/${stem}.md`;
    for (let n = 2; existsSync(join(root, ...rel.split('/'))); n += 1) rel = `${folder}/${stem}-${n}.md`;
    const full = this.safePath(rel);
    writeFileSync(full, content, { encoding: 'utf8', flag: 'wx' });
    this.cache.delete(rel);
    this.ctx.events.emit({ type: 'data:changed', namespace: 'vault' });
    return { path: rel };
  }

  /**
   * A note the system keeps up to date in its own folder, under one name. It is written over only while it is still
   * what the system wrote last (`last` = the text it wrote, as `noteStamp` gives it): a note the owner has changed or
   * put there himself stays, and `null` says so.
   */
  keep(name: string, content: string, last: string | null): { path: string; stamp: string } | null {
    const folder = this.zones().system;
    const rel = `${folder}/${name.replace(/\.md$/i, '')}.md`;
    const root = this.root();
    const there = root && folder ? join(root, ...rel.split('/')) : '';
    if (!there || !existsSync(there)) return { path: this.create(name, content).path, stamp: noteStamp(content) };
    if (noteStamp(readFileSync(this.safePath(rel), 'utf8')) !== last) return null;
    if (noteStamp(content) !== last) {
      writeFileSync(this.safePath(rel), content, 'utf8');
      this.cache.delete(rel);
      this.ctx.events.emit({ type: 'data:changed', namespace: 'vault' });
    }
    return { path: rel, stamp: noteStamp(content) };
  }

  /** Notes whose `desk:` frontmatter points at an entity (`lead:12`). */
  byEntity(type: string, id: number): { path: string; title: string }[] {
    const key = `${type}:${id}`;
    return this.scan()
      .notes.filter((n) => n.desk.includes(key))
      .map((n) => ({ path: n.path, title: n.title }));
  }

  /** Watches the vault folder; changes in open zones become `data:changed` for the `vault` namespace (debounced). */
  startWatching(): void {
    this.stopWatching();
    const status = this.status();
    if (!status.exists) return;
    try {
      this.watcher = watch(status.path, { recursive: true }, (_event, name) => {
        if (!name) return;
        const rel = String(name).split(sep).join('/');
        if (/(^|\/)\./.test(rel)) return;
        // the owner's closed folders are not our business: their changes are not even noticed
        const zones = this.zones();
        const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
        if (/\.md$/i.test(rel) ? zoneOf(rel, zones) === 'closed' : !folderMayOpen(rel, zones) && !(dir && folderMayOpen(dir, zones))) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.ctx.events.emit({ type: 'data:changed', namespace: 'vault' }), 400);
      });
      this.watcher.on('error', (error) => this.ctx.log.warn('vault watcher failed', error));
      this.watchedRoot = status.path;
    } catch (error) {
      this.ctx.log.warn('vault folder cannot be watched; refresh by hand', error);
    }
  }

  stopWatching(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.watchedRoot = '';
  }

  watching(): string {
    return this.watchedRoot;
  }
}
