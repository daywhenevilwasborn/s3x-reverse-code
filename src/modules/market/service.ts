import { DeskError } from '@shared/ipc';
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import type { BrowserMeasure, KeywordInput, MarketBoard, MarketRow, MarketShopRef, MarketStatus } from './contract';
import type { EtsyApi } from './etsy';
import { GIANT_SALES, isYoungWinner, median, salesPerYear, scoreOf, toUsd, verdictOf, type Verdict } from './score';

/** How many leading shops of a phrase are looked at; their counters are the demand signal. */
const TOP_SHOPS = 10;
/** A shop's counters are re-read at most weekly: they move slowly and every read costs a request. */
const SHOP_FRESH_MS = 7 * 86_400_000;
/** A phrase is measured again at most daily; the watch walks the oldest first. */
const RECHECK_MS = 22 * 3_600_000;
/** listings on one page of a marketplace search, to turn a page count into a rough number of results */
const PER_PAGE = 48;

interface KwRow {
  id: number;
  keyword: string;
  niche: string;
  product: string;
  source: string;
  active: number;
  note: string;
  last_checked_at: string | null;
}
interface SnapRow {
  keyword_id: number;
  at: string;
  via: string;
  results: number | null;
  median_price: number | null;
  currency: string;
  shop_sales_yr: number;
  young_winners: number;
  score: number;
  detail: string;
}

export interface MarketDeps {
  /** the Etsy client when the key is set, null otherwise */
  api: () => EtsyApi | null;
  everyMin?: number;
}

export class MarketService {
  private readonly db: Db;
  private lastError: string | null = null;
  private lastScanAt: string | null = null;
  private busy = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly deps: MarketDeps,
  ) {
    this.db = ctx.db;
  }

  get everyMin(): number {
    return this.deps.everyMin ?? 3;
  }

  private now(): string {
    return nowIso(this.ctx.clock);
  }

  add(items: KeywordInput[], source: 'owner' | 'agent' | 'seed'): number {
    const put = this.db.prepare('INSERT OR IGNORE INTO market_keywords (keyword, niche, product, source, created_at) VALUES (?, ?, ?, ?, ?)');
    let added = 0;
    for (const i of items) added += put.run(i.keyword.trim().toLowerCase(), i.niche, i.product, source, this.now()).changes;
    return added;
  }

  setActive(id: number, active: boolean): MarketRow {
    this.db.prepare('UPDATE market_keywords SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
    return this.row(id);
  }

  remove(id: number): void {
    this.db.prepare('DELETE FROM market_keywords WHERE id = ?').run(id);
  }

  private snapshot(keywordId: number, s: { via: string; results: number | null; sampled: number; medianPrice: number | null; currency: string; shops: MarketShopRef[]; favorites?: number | null; views?: number | null; at?: string; extra?: Record<string, unknown> }): void {
    const at = s.at ?? this.now();
    const when = new Date(at);
    const shopSalesYr = Math.round(s.shops.reduce((sum, sh) => sum + (sh.sales && sh.since ? salesPerYear(sh.sales, sh.since, when) : 0), 0));
    const young = s.shops.filter((sh) => isYoungWinner(sh.sales, sh.since, when));
    const youngWinners = young.length;
    const youngSalesYr = Math.round(young.reduce((sum, sh) => sum + salesPerYear(sh.sales ?? 0, sh.since ?? when.getUTCFullYear(), when), 0));
    const giants = s.shops.filter((sh) => (sh.sales ?? 0) >= GIANT_SALES).length;
    const medianUsd = s.medianPrice === null ? null : toUsd(s.medianPrice, s.currency || 'USD');
    const score = scoreOf({ results: s.results, youngWinners, youngSalesYr, giants, medianUsd });
    this.db
      .prepare(
        `INSERT INTO market_snapshots (keyword_id, at, via, results, sampled, median_price, currency, shop_sales_yr, young_winners, favorites, views, score, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(keywordId, at, s.via, s.results, s.sampled, s.medianPrice, s.currency, shopSalesYr, youngWinners, s.favorites ?? null, s.views ?? null, score, JSON.stringify({ shops: s.shops, medianUsd, youngSalesYr, giants, ...(s.extra ?? {}) }));
    this.db.prepare('UPDATE market_keywords SET last_checked_at = ? WHERE id = ? AND (last_checked_at IS NULL OR last_checked_at < ?)').run(at, keywordId, at);
  }

  /** The first research, read by hand in a browser: starts the history of each phrase. */
  importBrowser(items: BrowserMeasure[]): { keywords: number; measurements: number } {
    let keywords = 0;
    let measurements = 0;
    this.db.transaction(() => {
      for (const m of items) {
        keywords += this.add([m], 'seed');
        const kw = this.db.prepare('SELECT id FROM market_keywords WHERE keyword = ?').get(m.keyword) as { id: number };
        if (m.note) this.db.prepare("UPDATE market_keywords SET note = ? WHERE id = ? AND note = ''").run(m.note, kw.id);
        const seen = this.db.prepare("SELECT 1 FROM market_snapshots WHERE keyword_id = ? AND at = ? AND via = 'browser'").get(kw.id, m.at);
        if (seen) continue;
        this.snapshot(kw.id, { via: 'browser', at: m.at, results: m.pages ? m.pages * PER_PAGE : null, sampled: m.sampled, medianPrice: m.medianPrice, currency: m.currency, shops: m.shops, extra: { pages: m.pages, estimated: true } });
        measurements += 1;
      }
    })();
    return { keywords, measurements };
  }

  /** Measures one phrase through the API: the listings that answer it and the counters of its leading shops. */
  async measure(id: number): Promise<MarketRow> {
    const api = this.deps.api();
    if (!api) throw new DeskError('VALIDATION', 'нет ключа Etsy API (Настройки → Секреты)');
    const kw = this.db.prepare('SELECT * FROM market_keywords WHERE id = ?').get(id) as KwRow | undefined;
    if (!kw) throw new DeskError('NOT_FOUND', `keyword ${id}`);
    const found = await api.search(kw.keyword, 50);
    const shopIds: number[] = [];
    for (const l of found.listings) if (!shopIds.includes(l.shopId) && shopIds.length < TOP_SHOPS) shopIds.push(l.shopId);
    const shops: MarketShopRef[] = [];
    for (const shopId of shopIds) {
      const cached = this.db.prepare('SELECT name, sales, since_year AS since, seen_at FROM market_shops WHERE shop_id = ?').get(shopId) as (MarketShopRef & { seen_at: string }) | undefined;
      if (cached && this.ctx.clock.now().getTime() - Date.parse(cached.seen_at) < SHOP_FRESH_MS) {
        shops.push({ name: cached.name, sales: cached.sales, since: cached.since });
        continue;
      }
      const sh = await api.shop(shopId);
      if (!sh) continue;
      this.db
        .prepare('INSERT INTO market_shops (name, shop_id, sales, since_year, listings, seen_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET shop_id = excluded.shop_id, sales = excluded.sales, since_year = excluded.since_year, listings = excluded.listings, seen_at = excluded.seen_at')
        .run(sh.name, sh.shopId, sh.sales, sh.sinceYear, sh.listings, this.now());
      shops.push({ name: sh.name, sales: sh.sales, since: sh.sinceYear });
    }
    const currency = found.listings.find((l) => l.currency)?.currency ?? 'USD';
    const prices = found.listings.filter((l) => l.price !== null && l.currency === currency).map((l) => l.price as number);
    this.snapshot(id, {
      via: 'etsy-api',
      results: found.count,
      sampled: found.listings.length,
      medianPrice: median(prices),
      currency,
      shops,
      favorites: found.listings.reduce((s, l) => s + l.favorites, 0),
      views: found.listings.reduce((s, l) => s + l.views, 0),
      extra: { digitalShare: found.listings.length ? Math.round((found.listings.filter((l) => l.digital).length / found.listings.length) * 100) / 100 : null },
    });
    this.lastScanAt = this.now();
    return this.row(id);
  }

  /** One step of the 24/7 watch: the active phrase measured longest ago (never measured first). */
  async scanNext(): Promise<MarketRow | null> {
    if (this.busy || !this.deps.api()) return null;
    const cutoff = new Date(this.ctx.clock.now().getTime() - RECHECK_MS).toISOString();
    const next = this.db.prepare('SELECT id FROM market_keywords WHERE active = 1 AND (last_checked_at IS NULL OR last_checked_at < ?) ORDER BY last_checked_at IS NOT NULL, last_checked_at, id LIMIT 1').get(cutoff) as { id: number } | undefined;
    if (!next) return null;
    this.busy = true;
    try {
      const row = await this.measure(next.id);
      this.lastError = null;
      return row;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      // a failed phrase is not retried at once: the watch moves on and comes back in a day
      this.db.prepare('UPDATE market_keywords SET last_checked_at = ? WHERE id = ?').run(this.now(), next.id);
      throw e;
    } finally {
      this.busy = false;
    }
  }

  /** Whether it is time for the next step of the watch. */
  due(now: Date): boolean {
    if (this.busy || !this.deps.api()) return false;
    return !this.lastScanAt || now.getTime() - Date.parse(this.lastScanAt) >= this.everyMin * 60_000;
  }

  markTried(): void {
    this.lastScanAt = this.now();
  }

  private toRow(k: KwRow): MarketRow {
    const snaps = this.db.prepare('SELECT * FROM market_snapshots WHERE keyword_id = ? ORDER BY at DESC, id DESC LIMIT 2').all(k.id) as SnapRow[];
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM market_snapshots WHERE keyword_id = ?').get(k.id) as { n: number }).n;
    const last = snaps[0];
    const detail = last ? (JSON.parse(last.detail) as { shops?: MarketShopRef[]; medianUsd?: number | null; youngSalesYr?: number; giants?: number }) : {};
    const medianUsd = detail.medianUsd ?? null;
    const youngSalesYr = detail.youngSalesYr ?? 0;
    const giants = detail.giants ?? 0;
    const verdict: Verdict | null = last ? verdictOf({ results: last.results, youngWinners: last.young_winners, youngSalesYr, giants, medianUsd }) : null;
    return {
      id: k.id,
      keyword: k.keyword,
      niche: k.niche,
      product: k.product,
      source: k.source,
      active: k.active === 1,
      note: k.note,
      lastCheckedAt: k.last_checked_at,
      measurements: n,
      via: last?.via ?? null,
      results: last?.results ?? null,
      medianUsd,
      shopSalesYr: last?.shop_sales_yr ?? 0,
      youngWinners: last?.young_winners ?? 0,
      youngSalesYr,
      giants,
      score: last?.score ?? null,
      verdict,
      trend: snaps[1] && last ? Math.round((last.score - snaps[1].score) * 10) / 10 : null,
      topShops: (detail.shops ?? []).slice().sort((a, b) => (b.sales ?? 0) - (a.sales ?? 0)).slice(0, 5),
    };
  }

  row(id: number): MarketRow {
    const k = this.db.prepare('SELECT * FROM market_keywords WHERE id = ?').get(id) as KwRow | undefined;
    if (!k) throw new DeskError('NOT_FOUND', `keyword ${id}`);
    return this.toRow(k);
  }

  status(): MarketStatus {
    const day = this.now().slice(0, 10);
    return {
      hasKey: this.deps.api() !== null,
      watching: (this.db.prepare('SELECT COUNT(*) AS n FROM market_keywords WHERE active = 1').get() as { n: number }).n,
      measuredToday: (this.db.prepare('SELECT COUNT(*) AS n FROM market_snapshots WHERE substr(at, 1, 10) = ?').get(day) as { n: number }).n,
      lastScanAt: this.lastScanAt,
      lastError: this.lastError,
      everyMin: this.everyMin,
    };
  }

  board(): MarketBoard {
    const rows = (this.db.prepare('SELECT * FROM market_keywords ORDER BY id').all() as KwRow[]).map((k) => this.toRow(k));
    rows.sort((a, b) => (b.score ?? -999) - (a.score ?? -999));
    const counts: Record<Verdict, number> = { go: 0, watch: 0, skip: 0 };
    for (const r of rows) if (r.verdict) counts[r.verdict] += 1;
    return { rows, status: this.status(), counts };
  }

  history(id: number): { at: string; score: number; shopSalesYr: number; results: number | null; via: string }[] {
    return (this.db.prepare('SELECT at, score, shop_sales_yr AS shopSalesYr, results, via FROM market_snapshots WHERE keyword_id = ? ORDER BY at').all(id) as { at: string; score: number; shopSalesYr: number; results: number | null; via: string }[]);
  }
}
