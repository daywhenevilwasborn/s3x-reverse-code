import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { likePattern } from '@main/db/util';
import type { Gig, GigKind, GigQuery, GigSourceInfo, GigStatus } from './contract';
import { GIG_SOURCES, scoreGig } from './sources';

interface GigRow {
  id: number;
  source: string;
  title: string;
  company: string;
  url: string;
  budget: string;
  summary: string;
  kind: GigKind;
  score: number;
  status: GigStatus;
  posted_at: string | null;
  fetched_at: string;
}

const toGig = (r: GigRow): Gig => ({
  id: r.id,
  source: r.source,
  title: r.title,
  company: r.company,
  url: r.url,
  budget: r.budget,
  summary: r.summary,
  kind: r.kind,
  score: r.score,
  status: r.status,
  postedAt: r.posted_at,
  fetchedAt: r.fetched_at,
});

const FETCH_TIMEOUT_MS = 20_000;
const KEEP_DAYS = 45;
const MAX_BODY = 6_000_000;

type Deps = Pick<AppContext, 'db' | 'clock' | 'http' | 'log'>;

export class GigsService {
  constructor(private readonly deps: Deps) {}

  private get db() {
    return this.deps.db;
  }

  list(query: GigQuery): Gig[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.status !== 'all') {
      where.push('status = ?');
      params.push(query.status);
    }
    if (query.source) {
      where.push('source = ?');
      params.push(query.source);
    }
    if (!query.everything) where.push('score > 0');
    where.push('COALESCE(posted_at, fetched_at) >= ?');
    params.push(new Date(this.deps.clock.now().getTime() - query.maxAgeDays * 86_400_000).toISOString());
    if (query.q) {
      where.push("(lower(title) LIKE ? ESCAPE '\\' OR lower(company) LIKE ? ESCAPE '\\' OR lower(summary) LIKE ? ESCAPE '\\')");
      const p = likePattern(query.q);
      params.push(p, p, p);
    }
    const rows = this.db
      .prepare(`SELECT * FROM gigs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${query.sort === 'fresh' ? '' : 'score DESC, '}COALESCE(posted_at, fetched_at) DESC LIMIT ?`)
      .all(...params, query.limit) as GigRow[];
    return rows.map(toGig);
  }

  get(id: number): Gig {
    const row = this.db.prepare('SELECT * FROM gigs WHERE id = ?').get(id) as GigRow | undefined;
    if (!row) throw new DeskError('NOT_FOUND', `gig ${id} not found`);
    return toGig(row);
  }

  setStatus(id: number, status: GigStatus): Gig {
    this.get(id);
    this.db.prepare('UPDATE gigs SET status = ? WHERE id = ?').run(status, id);
    return this.get(id);
  }

  /** How many fresh listings on our topics arrived in the last day (dashboard counter). */
  freshCount(): number {
    const since = new Date(this.deps.clock.now().getTime() - 86_400_000).toISOString();
    return (this.db.prepare("SELECT COUNT(*) AS n FROM gigs WHERE status = 'new' AND score > 0 AND fetched_at >= ?").get(since) as { n: number }).n;
  }

  sources(): GigSourceInfo[] {
    const state = new Map((this.db.prepare('SELECT * FROM gig_sources').all() as { source: string; last_ok_at: string | null; last_error: string | null }[]).map((r) => [r.source, r]));
    const counts = new Map((this.db.prepare("SELECT source, COUNT(*) AS n FROM gigs WHERE score > 0 GROUP BY source").all() as { source: string; n: number }[]).map((r) => [r.source, r.n]));
    return GIG_SOURCES.map((s) => ({ id: s.id, label: s.label, count: counts.get(s.id) ?? 0, lastOkAt: state.get(s.id)?.last_ok_at ?? null, lastError: state.get(s.id)?.last_error ?? null }));
  }

  /** The rules of the score change over time; keeping every row on the current rules is cheap. */
  private rescore(): void {
    const rows = this.db.prepare('SELECT id, title, summary, company, kind, score FROM gigs').all() as Pick<GigRow, 'id' | 'title' | 'summary' | 'company' | 'kind' | 'score'>[];
    const update = this.db.prepare('UPDATE gigs SET score = ? WHERE id = ?');
    this.db.transaction(() => {
      for (const r of rows) {
        const next = scoreGig(r.title, `${r.summary} ${r.company}`, r.kind);
        if (next !== r.score) update.run(next, r.id);
      }
    })();
  }

  /** Reads every feed; a broken feed is reported and never stops the others. */
  async refresh(): Promise<{ added: number; errors: { source: string; message: string }[] }> {
    const now = nowIso(this.deps.clock);
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO gigs (source, ext_id, title, company, url, budget, summary, kind, score, posted_at, fetched_at)
       VALUES (@source, @extId, @title, @company, @url, @budget, @summary, @kind, @score, @postedAt, @now)`,
    );
    const mark = this.db.prepare(
      `INSERT INTO gig_sources (source, last_ok_at, last_error) VALUES (?, ?, ?)
       ON CONFLICT (source) DO UPDATE SET last_ok_at = COALESCE(excluded.last_ok_at, last_ok_at), last_error = excluded.last_error`,
    );
    let added = 0;
    const errors: { source: string; message: string }[] = [];
    for (const source of GIG_SOURCES) {
      try {
        const response = await this.deps.http(source.url, {
          headers: { 'user-agent': 'S3X-REVERSE/0.1 (personal desk; reads public feeds)', accept: 'application/json, application/rss+xml, application/atom+xml, */*' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = await response.text();
        if (body.length > MAX_BODY) throw new Error('feed is too large');
        const found = source.parse(body);
        const tx = this.db.transaction(() => {
          for (const g of found) {
            const result = insert.run({ ...g, source: source.id, score: scoreGig(g.title, `${g.summary} ${g.company}`, g.kind), now });
            added += result.changes;
          }
        });
        tx();
        mark.run(source.id, now, null);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ source: source.id, message });
        mark.run(source.id, null, message.slice(0, 200));
        this.deps.log.warn(`gig feed ${source.id} failed`, error);
      }
    }
    this.rescore();
    const cutoff = new Date(this.deps.clock.now().getTime() - KEEP_DAYS * 86_400_000).toISOString();
    this.db.prepare("DELETE FROM gigs WHERE status IN ('new', 'skip') AND fetched_at < ?").run(cutoff);
    return { added, errors };
  }
}
