import { isChallenge, isPaused, isRefusal, refused, walled, wallGone } from '@main/core/site-pause';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { hasTable, likePattern } from '@main/db/util';
import type { Gig, GigKind, GigQuery, GigSourceInfo, GigStatus } from './contract';
import { GIG_SOURCES, scoreGig, type RawGig } from './sources';
import { GigVerdicts } from './verdicts';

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
  offers: number | null;
  category: string;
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
  offers: r.offers,
  category: r.category,
  bid: null,
  verdict: null,
});

const FETCH_TIMEOUT_MS = 20_000;
const KEEP_DAYS = 45;
const MAX_BODY = 6_000_000;

type Deps = Pick<AppContext, 'db' | 'clock' | 'http' | 'log' | 'state'> & Partial<Pick<AppContext, 'health' | 'secrets' | 'notifier'>>;

/** A feed that now answers programs with Cloudflare's browser check (see site-pause.ts `walled`). */
class Walled extends Error {}
export const WALL_NOTE = 'сайт пускает только браузер (проверка Cloudflare); не обходим — заказы оттуда смотрим в браузере, REVERSE спрашивает раз в сутки';

/** Reddit wants a unique, descriptive agent; no user name in it (it stays on this machine's requests only). */
const REDDIT_UA = 'windows:s3x-reverse:v0.1 (personal desk, reads public posts)';

/** A position is not an order: what a list of orders shows unless everything is asked for. */
const OURS = "score > 0 AND kind <> 'job'";

export class GigsService {
  readonly verdicts: GigVerdicts;

  constructor(private readonly deps: Deps) {
    this.verdicts = new GigVerdicts(deps.db, deps.clock);
  }

  private redditToken: { value: string; until: number } | null = null;

  /** An app-only, read-only Reddit token for the key the owner entered; kept until a minute before it expires. */
  private async reddit(): Promise<string | null> {
    const key = this.deps.secrets?.get('reddit.app') ?? null;
    if (!key) return null;
    const now = this.deps.clock.now().getTime();
    if (this.redditToken && this.redditToken.until - 60_000 > now) return this.redditToken.value;
    const response = await this.deps.http('https://www.reddit.com/api/v1/access_token', {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(key).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded', 'user-agent': REDDIT_UA },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Reddit: ключ не принят (HTTP ${response.status})`);
    const data = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof data.access_token !== 'string') throw new Error('Reddit: в ответе нет токена');
    this.redditToken = { value: data.access_token, until: now + (typeof data.expires_in === 'number' ? data.expires_in : 3600) * 1000 };
    return this.redditToken.value;
  }

  private get db() {
    return this.deps.db;
  }

  list(query: GigQuery): Gig[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.judged) where.push('id IN (SELECT gig_id FROM gig_verdicts)');
    else if (query.status !== 'all') {
      where.push('status = ?');
      params.push(query.status);
    }
    if (query.source) {
      where.push('source = ?');
      params.push(query.source);
    }
    if (!query.everything && !query.judged) where.push(OURS);
    where.push('COALESCE(posted_at, fetched_at) >= ?');
    params.push(new Date(this.deps.clock.now().getTime() - query.maxAgeDays * 86_400_000).toISOString());
    if (query.q) {
      where.push("(lower(title) LIKE ? ESCAPE '\\' OR lower(company) LIKE ? ESCAPE '\\' OR lower(summary) LIKE ? ESCAPE '\\')");
      const p = likePattern(query.q);
      params.push(p, p, p);
    }
    const rows = this.db
      // an order that suits us and waits for the owner's word stands first
      .prepare(`SELECT * FROM gigs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY (status <> 'applied' AND id IN (SELECT gig_id FROM gig_verdicts WHERE fit = 1 AND answer = '')) DESC, ${query.sort === 'fresh' ? '' : 'score DESC, '}COALESCE(posted_at, fetched_at) DESC LIMIT ?`)
      .all(...params, query.limit) as GigRow[];
    return this.dressed(rows.map(toGig));
  }

  /** Puts our offer and our verdict (if any) next to each order. */
  private dressed(plain: Gig[]): Gig[] {
    const verdicts = this.verdicts.of(plain.map((g) => g.id));
    const list = plain.map((g) => ({ ...g, verdict: verdicts.get(g.id) ?? null }));
    if (list.length === 0 || !hasTable(this.db, 'bids')) return list;
    const rows = this.db
      .prepare(`SELECT gig_id AS gigId, id, status FROM bids WHERE gig_id IN (${list.map(() => '?').join(',')}) ORDER BY id`)
      .all(...list.map((g) => g.id)) as { gigId: number; id: number; status: string }[];
    const byGig = new Map(rows.map((r) => [r.gigId, { id: r.id, status: r.status }]));
    return list.map((g) => ({ ...g, bid: byGig.get(g.id) ?? null }));
  }

  get(id: number): Gig {
    const row = this.db.prepare('SELECT * FROM gigs WHERE id = ?').get(id) as GigRow | undefined;
    if (!row) throw new DeskError('NOT_FOUND', `gig ${id} not found`);
    return this.dressed([toGig(row)])[0]!;
  }

  /** Those of these listings that are still kept, in no order. */
  many(ids: readonly number[]): Gig[] {
    if (ids.length === 0) return [];
    return (this.db.prepare(`SELECT * FROM gigs WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as GigRow[]).map(toGig);
  }

  setStatus(id: number, status: GigStatus): Gig {
    this.get(id);
    this.db.prepare('UPDATE gigs SET status = ? WHERE id = ?').run(status, id);
    return this.get(id);
  }

  /** How many fresh listings on our topics arrived in the last day (dashboard counter). */
  freshCount(): number {
    const since = new Date(this.deps.clock.now().getTime() - 86_400_000).toISOString();
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM gigs WHERE status = 'new' AND ${OURS} AND fetched_at >= ?`).get(since) as { n: number }).n;
  }

  /** New Useme orders of the last poll (every 20 minutes): how many, and the best match among them (one toast per batch, not one per order). */
  freshUseme(withinMinutes = 25): { count: number; best: Gig; batch: string } | null {
    const since = new Date(this.deps.clock.now().getTime() - withinMinutes * 60_000).toISOString();
    const rows = this.db
      .prepare("SELECT * FROM gigs WHERE source = 'useme' AND status = 'new' AND fetched_at >= ? ORDER BY score DESC, id DESC")
      .all(since) as GigRow[];
    if (rows.length === 0) return null;
    const batch = rows.reduce((max, r) => (r.fetched_at > max ? r.fetched_at : max), '').slice(0, 16);
    return { count: rows.length, best: toGig(rows[0]!), batch };
  }

  sources(): GigSourceInfo[] {
    const state = new Map((this.db.prepare('SELECT * FROM gig_sources').all() as { source: string; last_ok_at: string | null; last_error: string | null }[]).map((r) => [r.source, r]));
    const counts = new Map((this.db.prepare("SELECT source, COUNT(*) AS n FROM gigs WHERE score > 0 GROUP BY source").all() as { source: string; n: number }[]).map((r) => [r.source, r.n]));
    // without the owner's Reddit key the Reddit boards are not part of the list at all (he cannot get one)
    const reddit = !!this.deps.secrets?.get('reddit.app');
    return GIG_SOURCES.filter((s) => reddit || s.auth !== 'reddit').map((s) => ({ id: s.id, label: s.label, count: counts.get(s.id) ?? 0, lastOkAt: state.get(s.id)?.last_ok_at ?? null, lastError: state.get(s.id)?.last_error ?? null }));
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

  /** Reads every feed (or just `only`); a broken feed is reported and never stops the others. */
  async refresh(only?: string): Promise<{ added: number; errors: { source: string; message: string }[] }> {
    const now = nowIso(this.deps.clock);
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO gigs (source, ext_id, title, company, url, budget, summary, kind, score, posted_at, fetched_at, offers, category)
       VALUES (@source, @extId, @title, @company, @url, @budget, @summary, @kind, @score, @postedAt, @now, @offers, @category)`,
    );
    // a listing we already hold: only the number of offers moves
    const refreshOffers = this.db.prepare('UPDATE gigs SET offers = ? WHERE source = ? AND ext_id = ? AND offers IS NOT ?');
    const mark = this.db.prepare(
      `INSERT INTO gig_sources (source, last_ok_at, last_error) VALUES (?, ?, ?)
       ON CONFLICT (source) DO UPDATE SET last_ok_at = COALESCE(excluded.last_ok_at, last_ok_at), last_error = excluded.last_error`,
    );
    let added = 0;
    const errors: { source: string; message: string }[] = [];
    for (const source of GIG_SOURCES) {
      if (only && source.id !== only) continue;
      // read a moment ago (the app was restarted, or two timers met): leave the site alone
      if (source.minGapMs) {
        const last = (this.db.prepare('SELECT last_ok_at FROM gig_sources WHERE source = ?').get(source.id) as { last_ok_at: string | null } | undefined)?.last_ok_at;
        if (last && this.deps.clock.now().getTime() - Date.parse(last) < source.minGapMs) continue;
      }
      if (isPaused(this.deps, source.id)) continue;
      // a Reddit board without the owner's app key is simply off (he cannot get a key): no request, no note
      if (source.auth === 'reddit' && !this.deps.secrets?.get('reddit.app')) continue;
      try {
        const auth: Record<string, string> = {};
        if (source.auth === 'reddit') {
          auth['authorization'] = `bearer ${await this.reddit()}`;
          auth['user-agent'] = REDDIT_UA;
        }
        const urls = source.pages ? Array.from({ length: source.pages.count }, (_, i) => source.pages!.url(i + 1)) : [source.url];
        const found: RawGig[] = [];
        for (const [i, url] of urls.entries()) {
          if (i > 0) await this.deps.clock.wait(source.pages!.pauseMs);
          const response = await this.deps.http(url, {
            headers: { 'user-agent': 'S3X-REVERSE/0.1 (personal desk; reads public feeds)', accept: 'application/json, application/rss+xml, application/atom+xml, text/html, */*', ...auth },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (!response.ok) {
            const page = isRefusal(response.status) || response.status === 503 ? await response.text().catch(() => '') : '';
            if (source.minGapMs && isChallenge(response, page)) {
              if (i > 0) break;
              throw new Walled(`HTTP ${response.status}`);
            }
            if (isRefusal(response.status) && source.minGapMs) refused(this.deps, source.id);
            // a later page failing keeps what the earlier ones gave
            if (i > 0) break;
            throw new Error(`HTTP ${response.status}`);
          }
          const body = await response.text();
          if (body.length > MAX_BODY) throw new Error('feed is too large');
          found.push(...source.parse(body));
        }
        const tx = this.db.transaction(() => {
          for (const g of found) {
            const offers = g.offers ?? null;
            const result = insert.run({ ...g, offers, category: g.category ?? '', source: source.id, score: scoreGig(g.title, `${g.summary} ${g.company}`, g.kind), now });
            added += result.changes;
            if (result.changes === 0 && offers !== null) refreshOffers.run(offers, source.id, g.extId, offers);
          }
        });
        tx();
        mark.run(source.id, now, null);
        this.deps.health?.ok(`gigs.${source.id}`, `лента заказов ${source.id}`);
        if (source.minGapMs && wallGone(this.deps, source.id)) {
          this.deps.notifier?.show({ title: `${source.label}: снова открыто`, body: 'Сайт опять пускает REVERSE: лента заказов читается сама.', kind: 'system', tone: 'ok' });
        }
      } catch (error) {
        if (error instanceof Walled) {
          // a wall is not a broken job: one quiet note, the row in «Стабильность» goes, and the next look is a day later
          mark.run(source.id, null, WALL_NOTE);
          this.deps.health?.retire(`gigs.${source.id}`, WALL_NOTE);
          if (walled(this.deps, source.id)) {
            this.deps.log.info(`gig feed ${source.id}: Cloudflare's browser check (${error.message}); asked again in a day`);
            this.deps.notifier?.show({ title: `${source.label}: только через браузер`, body: `С сегодняшнего дня ${WALL_NOTE}.`, kind: 'system', tone: 'info' });
          }
          continue;
        }
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ source: source.id, message });
        mark.run(source.id, null, message.slice(0, 200));
        this.deps.log.warn(`gig feed ${source.id} failed`, error);
        // a feed that is down for a day is a lost source of orders: three fetches in a row before it counts
        this.deps.health?.fail(`gigs.${source.id}`, `лента заказов ${source.id}`, { error: message.slice(0, 160), hint: 'источник мог сменить адрес или формат; сообщи Глазу', after: 3 });
      }
    }
    this.rescore();
    const cutoff = new Date(this.deps.clock.now().getTime() - KEEP_DAYS * 86_400_000).toISOString();
    this.db.prepare("DELETE FROM gigs WHERE status IN ('new', 'skip') AND fetched_at < ? AND id NOT IN (SELECT gig_id FROM gig_verdicts)").run(cutoff);
    return { added, errors };
  }
}
