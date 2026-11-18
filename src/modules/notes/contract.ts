import { z } from 'zod';
import { command, defineContract, mutation, NoInput, query } from '@shared/ipc';
import type { ParsedNote } from '@shared/vault';
import type { VaultZone } from '@shared/vault-zones';
import type { MemoryGalaxy } from './galaxy';
import { zId, zTitle } from '@shared/schemas';

export interface Note {
  id: number;
  title: string;
  body: string;
  tags: string[];
  /** Private notes are hidden from the assistant unless the user explicitly asks for them. */
  private: boolean;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NoteListItem {
  id: number;
  title: string;
  tags: string[];
  private: boolean;
  pinned: boolean;
  updatedAt: string;
  /** Excerpt; search hits are wrapped in \u0002…\u0003. */
  snippet: string;
}

export interface VaultStatus {
  path: string;
  exists: boolean;
  /** the folder the system may write in; empty when writing is off */
  systemFolder: string;
}
export interface VaultNoteMeta extends ParsedNote {
  mtimeMs: number;
  zone: Exclude<VaultZone, 'closed'>;
}

/** A folder of the vault for the zone picker (names only; nothing inside a closed folder is read). */
export interface VaultFolder {
  path: string;
  zone: VaultZone;
  /** how many sub-folders it has (the picker goes two levels deep) */
  depth: number;
}
export interface VaultScan {
  path: string;
  notes: VaultNoteMeta[];
  truncated: boolean;
}

const noteFields = z.object({
  title: zTitle,
  body: z.string().max(100_000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20),
  private: z.boolean(),
  pinned: z.boolean(),
});
export const NotePatchSchema = noteFields.partial();
export const NoteCreateSchema = noteFields.partial().required({ title: true });
export type NotePatch = z.output<typeof NotePatchSchema>;
export type NoteCreate = z.output<typeof NoteCreateSchema>;

export const notesContract = defineContract('notes', {
  /** Full-text search (FTS5) when `q` is set; `#tag` words in `q` filter by tag. */
  list: query(
    z
      .object({
        q: z.string().trim().max(200).optional(),
        tag: z.string().trim().max(40).optional(),
        limit: z.number().int().min(1).max(500).prefault(200),
      })
      .prefault({}),
  ).returns<{ items: NoteListItem[]; total: number }>(),
  get: query(z.object({ id: zId })).returns<Note>(),
  create: mutation(NoteCreateSchema).returns<Note>(),
  update: mutation(z.object({ id: zId, patch: NotePatchSchema })).returns<Note>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
  tags: query(NoInput).returns<{ tag: string; count: number }[]>(),

  /** The user's Markdown vault (read-only until an explicit Save). */
  vaultStatus: query(NoInput).returns<VaultStatus>(),
  vaultScan: query(NoInput).returns<VaultScan>(),
  vaultRead: query(z.object({ path: z.string().min(1).max(500) })).returns<{ path: string; content: string; mtimeMs: number }>(),
  /** Save: keeps `<file>.bak`; refuses when the file changed on disk since it was read. */
  vaultWrite: mutation(z.object({ path: z.string().min(1).max(500), content: z.string().max(2_100_000), baseMtimeMs: z.number() })).returns<{ mtimeMs: number; backup: string }>(),
  /** Opens a folder dialog and stores the choice as the vault (settings → Глаз). */
  vaultChoose: command(NoInput).returns<VaultStatus | null>(),
  /** Folders of the vault with their zone, two levels deep, for the zone picker. */
  vaultFolders: query(NoInput).returns<VaultFolder[]>(),
  /** The system's own note: created only inside the system folder, never overwrites. */
  vaultCreate: mutation(z.object({ name: z.string().trim().min(1).max(120), content: z.string().max(200_000) })).returns<{ path: string }>(),
  /** Notes whose `desk:` frontmatter points at an entity. */
  vaultByEntity: query(z.object({ type: z.enum(['lead', 'project', 'task', 'client']), id: zId })).returns<{ path: string; title: string }[]>(),
  /** The memory as a galaxy: the shared memory of the Eye and Llivel plus the open vault notes, with their links. */
  galaxy: query(NoInput).returns<MemoryGalaxy>(),
  /** One star's text: a memory note (read only) or a vault note. */
  galaxyRead: query(z.object({ source: z.enum(['memory', 'vault']), path: z.string().min(1).max(500) })).returns<{ path: string; content: string; mtimeMs: number }>(),
});
