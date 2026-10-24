import { isAbsolute } from 'node:path';
import { toDayKey, type DayKey } from '@shared/dates';
import type { ContentPlatform, ContentStatus } from '@shared/domain';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { defined, likePattern, placeholders, searchText } from '@main/db/util';
import type { ContentPost, PostCreate, PostPatch, PostQuery } from './contract';

interface PostRow {
  id: number;
  title: string;
  platform: ContentPlatform;
  status: ContentStatus;
  planned_on: string | null;
  planned_time: string | null;
  posted_at: string | null;
  files: string;
  notes: string;
  signal_number: number | null;
  created_at: string;
  updated_at: string;
}

const MAX_FILES = 20;

const parseFiles = (text: string): string[] => {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((f): f is string => typeof f === 'string') : [];
  } catch {
    return [];
  }
};

const toPost = (r: PostRow): ContentPost => ({
  id: r.id,
  title: r.title,
  platform: r.platform,
  status: r.status,
  plannedOn: r.planned_on,
  plannedTime: r.planned_time,
  postedAt: r.posted_at,
  files: parseFiles(r.files),
  notes: r.notes,
  signalNumber: r.signal_number,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

type Deps = Pick<AppContext, 'db' | 'clock' | 'activity'>;

export class ContentService {
  constructor(private readonly deps: Deps) {}

  private get db() {
    return this.deps.db;
  }

  today(): DayKey {
    return toDayKey(this.deps.clock.now());
  }

  list(query: PostQuery): ContentPost[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.from || query.to) {
      const range: string[] = [];
      if (query.from) {
        range.push('planned_on >= ?');
        params.push(query.from);
      }
      if (query.to) {
        range.push('planned_on <= ?');
        params.push(query.to);
      }
      where.push(query.unscheduled ? `((${range.join(' AND ')}) OR planned_on IS NULL)` : range.join(' AND '));
    } else if (!query.unscheduled) {
      where.push('planned_on IS NOT NULL');
    }
    if (query.platforms?.length) {
      where.push(`platform IN (${placeholders(query.platforms.length)})`);
      params.push(...query.platforms);
    }
    if (query.statuses?.length) {
      where.push(`status IN (${placeholders(query.statuses.length)})`);
      params.push(...query.statuses);
    }
    if (query.q) {
      where.push("search_text LIKE ? ESCAPE '\\'");
      params.push(likePattern(query.q));
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM content_posts ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY planned_on IS NULL, planned_on, planned_time IS NULL, planned_time, id`,
      )
      .all(...params) as PostRow[];
    return rows.map(toPost);
  }

  find(id: number): ContentPost | null {
    const row = this.db.prepare('SELECT * FROM content_posts WHERE id = ?').get(id) as PostRow | undefined;
    return row ? toPost(row) : null;
  }

  get(id: number): ContentPost {
    const post = this.find(id);
    if (!post) throw new DeskError('NOT_FOUND', `post #${id} not found`);
    return post;
  }

  create(input: PostCreate): ContentPost {
    const now = nowIso(this.deps.clock);
    const status = input.status ?? 'idea';
    const notes = input.notes ?? '';
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO content_posts (title, platform, status, planned_on, planned_time, posted_at, notes, signal_number, search_text, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.title,
          input.platform,
          status,
          input.plannedOn ?? null,
          input.plannedTime ?? null,
          status === 'posted' ? now : null,
          notes,
          input.signalNumber ?? null,
          searchText(input.title, notes),
          now,
          now,
        ).lastInsertRowid,
    );
    this.deps.activity.add('content', 'post.created', { title: input.title }, id);
    return this.get(id);
  }

  update(id: number, rawPatch: PostPatch): ContentPost {
    const current = this.get(id);
    const next = { ...current, ...defined(rawPatch) };
    const now = nowIso(this.deps.clock);
    const postedAt = next.status === 'posted' ? (current.postedAt ?? now) : null;
    this.db
      .prepare(
        `UPDATE content_posts SET title = ?, platform = ?, status = ?, planned_on = ?, planned_time = ?, posted_at = ?, notes = ?,
           signal_number = ?, search_text = ?, updated_at = ? WHERE id = ?`,
      )
      .run(next.title, next.platform, next.status, next.plannedOn, next.plannedTime, postedAt, next.notes, next.signalNumber, searchText(next.title, next.notes), now, id);
    if (next.status !== current.status) this.deps.activity.add('content', 'post.status', { title: next.title, status: next.status }, id);
    return this.get(id);
  }

  remove(id: number): void {
    this.get(id);
    this.db.prepare('DELETE FROM content_posts WHERE id = ?').run(id);
  }

  addFiles(id: number, paths: readonly string[]): ContentPost {
    const post = this.get(id);
    const files = [...post.files];
    for (const path of paths) {
      if (!isAbsolute(path) || files.includes(path)) continue;
      if (files.length >= MAX_FILES) throw new DeskError('LIMIT', `at most ${MAX_FILES} files per post`);
      files.push(path);
    }
    this.db.prepare('UPDATE content_posts SET files = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(files), nowIso(this.deps.clock), id);
    return this.get(id);
  }

  fileAt(id: number, index: number): string {
    const path = this.get(id).files[index];
    if (!path) throw new DeskError('NOT_FOUND', `file #${index} not attached to post #${id}`);
    return path;
  }

  removeFile(id: number, index: number): ContentPost {
    const post = this.get(id);
    this.fileAt(id, index);
    const files = post.files.filter((_, i) => i !== index);
    this.db.prepare('UPDATE content_posts SET files = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(files), nowIso(this.deps.clock), id);
    return this.get(id);
  }

  nextSignalNumber(): number {
    return ((this.db.prepare('SELECT MAX(signal_number) AS n FROM content_posts').get() as { n: number | null }).n ?? 0) + 1;
  }
}
