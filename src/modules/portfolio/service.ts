import type { AppContext, HttpFetch } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import { PORTFOLIO_URL, type PortfolioBoard, type PortfolioCount, type PortfolioSync, type PortfolioVisit, type PortfolioWatch } from './contract';

/** One note from the site's counter (lab-showcase/portfolio-v2/functions/lib/visits.ts). */
export interface RawVisit {
  key: string;
  kind: 'view' | 'leave';
  at: string;
  pid: string;
  vid?: string;
  ref?: string;
  src?: string;
  lang?: string;
  country?: string;
  city?: string;
  region?: string;
  org?: string;
  asn?: number;
  tz?: string;
  device?: string;
  os?: string;
  browser?: string;
  sec?: number;
  scroll?: number;
  seen?: string[];
  clicks?: string[];
}

interface Row {
  id: number;
  pid: string;
  vid: string;
  at: string;
  ref: string;
  src: string;
  lang: string;
  country: string;
  city: string;
  region: string;
  org: string;
  device: string;
  os: string;
  browser: string;
  sec: number;
  scroll: number;
  seen: string;
  clicks: string;
  match_kind: string;
  match_id: number;
  match_name: string;
}

/** A new visit worth a toast: from a company we wrote to, or through one of our tagged links. */
export interface NewsItem {
  id: number;
  matchName: string;
  src: string;
  city: string;
  country: string;
  device: string;
}

/** Legal forms and filler words: «Nordwave Sp. z o.o.» and «Nordwave» are the same company. */
const FILLER = /\b(sp|z|o|oo|spolka|spółka|sa|s|a|ltd|llc|inc|gmbh|plc|corp|corporation|company|co|group|grupa|holding|limited|the|polska|poland)\b/g;

export function normName(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(FILLER, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Networks of providers, clouds and mobile operators: a visit from them says nothing about a company. Without this, a
 * watch name like «Orange» or a lead called «Play Studio» would light up on every second visitor.
 */
const PROVIDERS = /\b(orange|play|t mobile|tmobile|plus|polkomtel|p4|netia|upc|vectra|inea|multimedia|toya|aster|exatel|nask|comcast|charter|verizon|at t|cox|spectrum|vodafone|telekom|telefonica|o2|google|amazon|microsoft|cloudflare|akamai|ovh|hetzner|digitalocean|apple|meta|facebook|zscaler|fastly|leaseweb|contabo|linode|choopa|vultr|starlink|kyivstar|lifecell|rostelecom|mts|beeline|megafon)\b/;

export const isProvider = (org: string): boolean => PROVIDERS.test(normName(org));

/** the org contains the whole name as words (short names need an exact match: «AB» must not match «ABC Telecom») */
export function nameMatches(org: string, name: string): boolean {
  const o = normName(org);
  const n = normName(name);
  if (n.length < 3 || !o) return false;
  if (n.length < 5) return o === n;
  return ` ${o} `.includes(` ${n} `);
}

const parse = (s: string): string[] => {
  try {
    const v = JSON.parse(s) as unknown;
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

const union = (a: string[], b: string[] | undefined, max: number): string[] => [...new Set([...a, ...(b ?? [])])].slice(0, max);

function top(values: string[], n = 8): PortfolioCount[] {
  const m = new Map<string, number>();
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([label, count]) => ({ label, count }));
}

const dayOf = (iso: string): string => iso.slice(0, 10);

export class PortfolioService {
  private readonly db: Db;
  readonly state: PortfolioSync & { busy: boolean; tried: number } = { configured: false, lastAt: '', lastError: '', took: 0, busy: false, tried: 0 };

  constructor(private readonly ctx: AppContext) {
    this.db = ctx.db;
  }

  /** the company a network belongs to: first our own list (CVs, letters), then leads we already wrote to */
  matchOf(org: string, src = ''): { kind: 'watch' | 'lead'; id: number; name: string } | null {
    // a letter's own link (outbox withTag): the surest match there is
    const tag = /^l(\d+)$/.exec(src);
    if (tag) {
      const l = this.db.prepare('SELECT id, name FROM leads WHERE id = ?').get(Number(tag[1])) as { id: number; name: string } | undefined;
      if (l) return { kind: 'lead', id: l.id, name: l.name };
    }
    if (!org || isProvider(org)) return null;
    for (const w of this.db.prepare('SELECT id, name FROM portfolio_watch ORDER BY id').all() as { id: number; name: string }[]) {
      if (nameMatches(org, w.name)) return { kind: 'watch', id: w.id, name: w.name };
    }
    const leads = this.db.prepare("SELECT id, name FROM leads WHERE status IN ('sent', 'replied', 'call', 'won') ORDER BY id DESC LIMIT 5000").all() as { id: number; name: string }[];
    for (const l of leads) {
      if (normName(l.name).length >= 5 && nameMatches(org, l.name)) return { kind: 'lead', id: l.id, name: l.name };
    }
    return null;
  }

  /** Saves the site's notes: a page's «view» and «leave» become one visit (they may arrive in any order). */
  ingest(notes: RawVisit[]): { saved: number; news: NewsItem[] } {
    const news: NewsItem[] = [];
    let saved = 0;
    this.db.transaction(() => {
      // views first: a leave that arrives with its view then updates the row the view made
      for (const n of [...notes].sort((a, b) => (a.kind === b.kind ? a.at.localeCompare(b.at) : a.kind === 'view' ? -1 : 1))) {
        if (!n.pid || !n.at) continue;
        const row = this.db.prepare('SELECT * FROM portfolio_visits WHERE pid = ?').get(n.pid) as Row | undefined;
        if (n.kind === 'view') {
          const match = this.matchOf(n.org ?? '', n.src ?? '');
          const fields = [n.vid ?? '', n.at, n.ref ?? '', n.src ?? '', n.lang ?? '', n.country ?? '', n.city ?? '', n.region ?? '', n.org ?? '', Number(n.asn) || 0, n.tz ?? '', n.device ?? '', n.os ?? '', n.browser ?? '', match?.kind ?? '', match?.id ?? 0, match?.name ?? ''];
          let id: number;
          if (row) {
            this.db
              .prepare('UPDATE portfolio_visits SET vid = ?, at = ?, ref = ?, src = ?, lang = ?, country = ?, city = ?, region = ?, org = ?, asn = ?, tz = ?, device = ?, os = ?, browser = ?, match_kind = ?, match_id = ?, match_name = ? WHERE id = ?')
              .run(...fields, row.id);
            id = row.id;
          } else {
            id = Number(
              this.db
                .prepare('INSERT INTO portfolio_visits (vid, at, ref, src, lang, country, city, region, org, asn, tz, device, os, browser, match_kind, match_id, match_name, pid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
                .run(...fields, n.pid).lastInsertRowid,
            );
          }
          // only the first time the view is seen: a repeated note is not news again
          if (!row || !row.vid) {
            saved++;
            if (match || n.src) news.push({ id, matchName: match?.name ?? '', src: n.src ?? '', city: n.city ?? '', country: n.country ?? '', device: n.device ?? '' });
          }
        } else {
          const sec = Math.max(0, Number(n.sec) || 0);
          const scroll = Math.max(0, Math.min(100, Number(n.scroll) || 0));
          if (row) {
            this.db
              .prepare('UPDATE portfolio_visits SET sec = ?, scroll = ?, seen = ?, clicks = ? WHERE id = ?')
              .run(Math.max(row.sec, sec), Math.max(row.scroll, scroll), JSON.stringify(union(parse(row.seen), n.seen, 10)), JSON.stringify(union(parse(row.clicks), n.clicks, 20)), row.id);
          } else {
            // the view note was lost (or not here yet): keep what the page said when it closed
            this.db
              .prepare('INSERT INTO portfolio_visits (pid, at, sec, scroll, seen, clicks) VALUES (?, ?, ?, ?, ?, ?)')
              .run(n.pid, n.at, sec, scroll, JSON.stringify(union([], n.seen, 10)), JSON.stringify(union([], n.clicks, 20)));
          }
        }
      }
    })();
    return { saved, news };
  }

  /** Takes the new notes from the site and tells it they are saved, so they leave Cloudflare. */
  async pull(http: HttpFetch, secret: string): Promise<{ took: number; news: NewsItem[] }> {
    const auth = { authorization: `Bearer ${secret}`, 'content-type': 'application/json' };
    const res = await http(`${PORTFOLIO_URL}/api/admin/visits`, { headers: auth });
    if (!res.ok) throw new Error(res.status === 401 ? 'сайт не принял ключ: ключ в REVERSE и секрет VISITS_SECRET на Cloudflare должны совпадать' : `сайт ответил ${res.status}`);
    const body = (await res.json()) as { visits?: RawVisit[] };
    const notes = (body.visits ?? []).filter((v) => v && typeof v.key === 'string' && typeof v.pid === 'string');
    if (!notes.length) return { took: 0, news: [] };
    const r = this.ingest(notes);
    const ack = await http(`${PORTFOLIO_URL}/api/admin/visits`, { method: 'POST', headers: auth, body: JSON.stringify({ done: notes.map((n) => n.key) }) });
    // saved here already: the same notes next time are merged again, nothing doubles (pid is unique)
    if (!ack.ok) throw new Error(`сайт не принял подтверждение: ${ack.status}`);
    return { took: notes.length, news: r.news };
  }

  watchAdd(name: string, note: string): number {
    const id = Number(this.db.prepare('INSERT INTO portfolio_watch (name, note, created_at) VALUES (?, ?, ?)').run(name, note, nowIso(this.ctx.clock)).lastInsertRowid);
    this.rematch();
    return id;
  }

  watchRemove(id: number): void {
    this.db.prepare('DELETE FROM portfolio_watch WHERE id = ?').run(id);
    this.rematch();
  }

  /**
   * «это был я»: the visit and every visit of the same browser that day (the same daily hash) leave the counts.
   * Returns how many visits it moved. Undo with mine = false.
   */
  markMine(id: number, mine: boolean): number {
    const row = this.db.prepare('SELECT vid FROM portfolio_visits WHERE id = ?').get(id) as { vid: string } | undefined;
    if (!row) return 0;
    const r = row.vid
      ? this.db.prepare('UPDATE portfolio_visits SET mine = ? WHERE vid = ?').run(mine ? 1 : 0, row.vid)
      : this.db.prepare('UPDATE portfolio_visits SET mine = ? WHERE id = ?').run(mine ? 1 : 0, id);
    return Number(r.changes);
  }

  unmarkAll(): number {
    return Number(this.db.prepare('UPDATE portfolio_visits SET mine = 0 WHERE mine = 1').run().changes);
  }

  /** the list changed: old visits are recognised again (a company added today may have looked yesterday) */
  private rematch(): void {
    const rows = this.db.prepare("SELECT id, org, src FROM portfolio_visits WHERE org != '' OR src != ''").all() as { id: number; org: string; src: string }[];
    const set = this.db.prepare('UPDATE portfolio_visits SET match_kind = ?, match_id = ?, match_name = ? WHERE id = ?');
    this.db.transaction(() => {
      for (const r of rows) {
        const m = this.matchOf(r.org, r.src);
        set.run(m?.kind ?? '', m?.id ?? 0, m?.name ?? '', r.id);
      }
    })();
  }

  board(sync: PortfolioSync): PortfolioBoard {
    const now = this.ctx.clock.now();
    const today = dayOf(now.toISOString());
    const since = (days: number): string => new Date(now.getTime() - days * 86_400_000).toISOString();
    // the owner's own visits («это был я») stay in the table but count nowhere
    const month = this.db.prepare('SELECT * FROM portfolio_visits WHERE at >= ? AND mine = 0 ORDER BY at DESC').all(since(30)) as Row[];
    const views = month.filter((r) => r.vid);
    const count = (rows: Row[]) => ({ views: rows.length, visitors: new Set(rows.map((r) => r.vid)).size });
    const week = views.filter((r) => r.at >= since(7));

    const days: PortfolioBoard['days'] = [];
    for (let i = 29; i >= 0; i--) {
      const d = dayOf(new Date(now.getTime() - i * 86_400_000).toISOString());
      days.push({ day: d, ...count(views.filter((r) => dayOf(r.at) === d)) });
    }
    const secs = month.map((r) => r.sec).filter((s) => s > 0).sort((a, b) => a - b);
    const all = (this.db.prepare("SELECT COUNT(*) AS n FROM portfolio_visits WHERE vid != '' AND mine = 0").get() as { n: number }).n;
    const mineCount = (this.db.prepare('SELECT COUNT(*) AS n FROM portfolio_visits WHERE mine = 1').get() as { n: number }).n;

    const watchRows = this.db.prepare('SELECT id, name, note FROM portfolio_watch ORDER BY name COLLATE NOCASE').all() as { id: number; name: string; note: string }[];
    const watch: PortfolioWatch[] = watchRows.map((w) => {
      const s = this.db.prepare("SELECT COUNT(*) AS n, MAX(at) AS last FROM portfolio_visits WHERE match_kind = 'watch' AND match_id = ? AND mine = 0").get(w.id) as { n: number; last: string | null };
      return { ...w, visits: s.n, lastAt: s.last ?? '' };
    });

    const recent = this.db.prepare('SELECT * FROM portfolio_visits WHERE mine = 0 ORDER BY at DESC LIMIT 100').all() as Row[];
    return {
      url: PORTFOLIO_URL,
      mine: mineCount,
      sync,
      totals: {
        today: count(views.filter((r) => dayOf(r.at) === today)),
        week: count(week),
        month: count(views),
        all,
        medianSec: secs.length ? secs[Math.floor(secs.length / 2)]! : 0,
        contactPct: month.length ? Math.round((month.filter((r) => parse(r.seen).includes('contact')).length / month.length) * 100) : 0,
      },
      days,
      refs: top(views.map((r) => r.ref || 'напрямую')),
      srcs: top(views.map((r) => r.src)),
      places: top(views.map((r) => [r.city, r.country].filter(Boolean).join(', '))),
      orgs: top(views.map((r) => r.org)),
      devices: top(views.map((r) => [r.device === 'mobile' ? 'телефон' : r.device === 'tablet' ? 'планшет' : r.device ? 'компьютер' : '', r.os].filter(Boolean).join(' · '))),
      clicks: top(month.flatMap((r) => parse(r.clicks)), 10),
      recent: recent.map(
        (r): PortfolioVisit => ({
          id: r.id,
          at: r.at,
          ref: r.ref,
          src: r.src,
          lang: r.lang,
          country: r.country,
          city: r.city,
          org: r.org,
          device: r.device,
          os: r.os,
          browser: r.browser,
          sec: r.sec,
          scroll: r.scroll,
          seen: parse(r.seen),
          clicks: parse(r.clicks),
          matchName: r.match_name,
          matchKind: (r.match_kind as PortfolioVisit['matchKind']) || '',
        }),
      ),
      watch,
    };
  }
}
