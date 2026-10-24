import { DeskError } from '@shared/ipc';
import { normalizeTags } from '@shared/text';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { bool } from '@main/db/connection';
import type { ReadOnlyDb } from '@main/db/readonly';
import { defined } from '@main/db/util';
import type { Note, NoteCreate, NoteListItem, NotePatch } from './contract';
import { MARK_CLOSE, MARK_OPEN, splitTagQuery, toFtsQuery } from './fts';

interface NoteRow {
  id: number;
  title: string;
  body: string;
  tags: string;
  private: number;
  pinned: number;
  created_at: string;
  updated_at: string;
}

interface ListRow {
  id: number;
  title: string;
  tags: string;
  private: number;
  pinned: number;
  updated_at: string;
  snippet: string;
}

export const tagsToColumn = (tags: readonly string[]): string => (tags.length ? ` ${normalizeTags(tags).join(' ')} ` : '');
export const tagsFromColumn = (column: string): string[] => column.trim().split(/\s+/).filter(Boolean);

const toNote = (r: NoteRow): Note => ({
  id: r.id,
  title: r.title,
  body: r.body,
  tags: tagsFromColumn(r.tags),
  private: r.private === 1,
  pinned: r.pinned === 1,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toItem = (r: ListRow): NoteListItem => ({
  id: r.id,
  title: r.title,
  tags: tagsFromColumn(r.tags),
  private: r.private === 1,
  pinned: r.pinned === 1,
  updatedAt: r.updated_at,
  snippet: r.snippet,
});

export interface NoteSearch {
  q?: string | undefined;
  tag?: string | undefined;
  limit: number;
  includePrivate: boolean;
}

/**
 * Note search shared by the UI (read-write connection) and the assistant tools (read-only one).
 */
export function searchNotes(db: ReadOnlyDb, search: NoteSearch): { items: NoteListItem[]; total: number } {
  const { text, tags } = splitTagQuery(search.q ?? '');
  if (search.tag) tags.push(...normalizeTags([search.tag]));
  const where: string[] = [];
  const params: unknown[] = [];
  for (const tag of tags) {
    where.push("n.tags LIKE ? ESCAPE '\\'");
    params.push(`% ${tag.replace(/[\\%_]/g, (m) => `\\${m}`)} %`);
  }
  if (!search.includePrivate) where.push('n.private = 0');
  const fts = toFtsQuery(text);
  if (fts) {
    const sqlWhere = ['notes_fts MATCH ?', ...where].join(' AND ');
    const rows = db.all<ListRow>(
      `SELECT n.id, n.title, n.tags, n.private, n.pinned, n.updated_at,
              snippet(notes_fts, -1, char(2), char(3), '…', 14) AS snippet
       FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid
       WHERE ${sqlWhere} ORDER BY n.pinned DESC, bm25(notes_fts, 4.0, 1.0, 2.0) LIMIT ?`,
      [fts, ...params, search.limit],
    );
    const total = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid WHERE ${sqlWhere}`, [fts, ...params])?.n ?? 0;
    return { items: rows.map(toItem), total };
  }
  const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db.all<ListRow>(
    `SELECT n.id, n.title, n.tags, n.private, n.pinned, n.updated_at, substr(n.body, 1, 180) AS snippet
     FROM notes n ${sqlWhere} ORDER BY n.pinned DESC, n.updated_at DESC LIMIT ?`,
    [...params, search.limit],
  );
  const total = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM notes n ${sqlWhere}`, params)?.n ?? 0;
  return { items: rows.map(toItem), total };
}

export const stripMarks = (text: string): string => text.split(MARK_OPEN).join('').split(MARK_CLOSE).join('');

type Deps = Pick<AppContext, 'db' | 'clock' | 'activity'>;

export class NotesService {
  constructor(private readonly deps: Deps) {}

  private get db() {
    return this.deps.db;
  }

  find(id: number): Note | null {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as NoteRow | undefined;
    return row ? toNote(row) : null;
  }

  get(id: number): Note {
    const note = this.find(id);
    if (!note) throw new DeskError('NOT_FOUND', `note #${id} not found`);
    return note;
  }

  create(input: NoteCreate): Note {
    const now = nowIso(this.deps.clock);
    const id = Number(
      this.db
        .prepare('INSERT INTO notes (title, body, tags, private, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(input.title, input.body ?? '', tagsToColumn(input.tags ?? []), bool(input.private ?? false), bool(input.pinned ?? false), now, now)
        .lastInsertRowid,
    );
    this.deps.activity.add('notes', 'note.created', { title: input.private ? '•••' : input.title }, id);
    return this.get(id);
  }

  update(id: number, rawPatch: NotePatch): Note {
    const next = { ...this.get(id), ...defined(rawPatch) };
    this.db
      .prepare('UPDATE notes SET title = ?, body = ?, tags = ?, private = ?, pinned = ?, updated_at = ? WHERE id = ?')
      .run(next.title, next.body, tagsToColumn(next.tags), bool(next.private), bool(next.pinned), nowIso(this.deps.clock), id);
    return this.get(id);
  }

  remove(id: number): void {
    const info = this.db.prepare('DELETE FROM notes WHERE id = ?').run(id);
    if (info.changes === 0) throw new DeskError('NOT_FOUND', `note #${id} not found`);
  }

  tags(): { tag: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const row of this.db.prepare("SELECT tags FROM notes WHERE tags != ''").all() as { tags: string }[]) {
      for (const tag of tagsFromColumn(row.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }
}
