/**
 * Etsy Open API v3, read-only public data: active listings for a phrase and the public counters of a shop.
 * The key is the owner's own (Settings → Секреты → «Ключ Etsy API», keystring:shared_secret); this side never
 * logs it. The official API is used instead of reading pages, so the 24/7 watch never trips Etsy's bot defences.
 */
export const ETSY_BASE = 'https://openapi.etsy.com/v3/application';

export interface EtsyListing {
  listingId: number;
  shopId: number;
  title: string;
  price: number | null;
  currency: string;
  favorites: number;
  views: number;
  digital: boolean;
  createdAt: number | null;
}

export interface EtsyShop {
  shopId: number;
  name: string;
  sales: number | null;
  sinceYear: number | null;
  listings: number | null;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function parseListings(json: unknown): { count: number | null; listings: EtsyListing[] } {
  const j = (json ?? {}) as { count?: unknown; results?: unknown };
  const rows = Array.isArray(j.results) ? (j.results as Record<string, unknown>[]) : [];
  const listings: EtsyListing[] = [];
  for (const r of rows) {
    const listingId = num(r['listing_id']);
    const shopId = num(r['shop_id']);
    if (listingId === null || shopId === null) continue;
    const p = (r['price'] ?? {}) as { amount?: unknown; divisor?: unknown; currency_code?: unknown };
    const amount = num(p.amount);
    const divisor = num(p.divisor) || 100;
    listings.push({
      listingId,
      shopId,
      title: typeof r['title'] === 'string' ? r['title'] : '',
      price: amount === null ? null : amount / divisor,
      currency: typeof p.currency_code === 'string' ? p.currency_code : '',
      favorites: num(r['num_favorers']) ?? 0,
      views: num(r['views']) ?? 0,
      digital: r['type'] === 'download' || r['is_digital'] === true,
      createdAt: num(r['original_creation_timestamp']) ?? num(r['creation_timestamp']),
    });
  }
  return { count: num(j.count), listings };
}

export function parseShop(json: unknown): EtsyShop | null {
  const r = (json ?? {}) as Record<string, unknown>;
  const shopId = num(r['shop_id']);
  if (shopId === null) return null;
  const created = num(r['create_date']) ?? num(r['created_timestamp']);
  return {
    shopId,
    name: typeof r['shop_name'] === 'string' ? r['shop_name'] : String(shopId),
    sales: num(r['transaction_sold_count']),
    sinceYear: created === null ? null : new Date(created * 1000).getUTCFullYear(),
    listings: num(r['listing_active_count']),
  };
}

export class EtsyApi {
  constructor(
    private readonly key: string,
    private readonly fetcher: Fetcher = (u, i) => fetch(u, i),
  ) {}

  private async get(path: string): Promise<unknown> {
    const r = await this.fetcher(`${ETSY_BASE}${path}`, { headers: { 'x-api-key': this.key, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (r.status === 429) throw new Error('etsy: too many requests (429)');
    if (r.status === 401 || r.status === 403) throw new Error(`etsy: the key is not accepted (${r.status})`);
    if (!r.ok) throw new Error(`etsy: HTTP ${r.status}`);
    return r.json();
  }

  async search(keyword: string, limit = 50): Promise<{ count: number | null; listings: EtsyListing[] }> {
    const q = new URLSearchParams({ keywords: keyword, limit: String(limit), sort_on: 'score' });
    return parseListings(await this.get(`/listings/active?${q.toString()}`));
  }

  async shop(shopId: number): Promise<EtsyShop | null> {
    return parseShop(await this.get(`/shops/${shopId}`));
  }
}
