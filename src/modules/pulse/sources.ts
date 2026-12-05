/**
 * Pulse sources: public, keyless market data on Solana memecoins (checked 28.11.2026). Each parser reads defensively —
 * a field that is missing or of the wrong type becomes null — because these feeds change shape without notice.
 * Only reading; nothing here signs, sends or trades.
 */

export const GT = 'https://api.geckoterminal.com/api/v2/networks/solana';
export const DEXS = 'https://api.dexscreener.com';
export const RUGCHECK = 'https://api.rugcheck.xyz/v1/tokens';
export const FNG_URL = 'https://api.alternative.me/fng/?limit=1';
export const CG_GLOBAL_URL = 'https://api.coingecko.com/api/v3/global';
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const JUP_PRICE = 'https://lite-api.jup.ag/price/v3';
export const NEWS_FEEDS: { id: string; label: string; url: string }[] = [
  { id: 'cointelegraph', label: 'Cointelegraph', url: 'https://cointelegraph.com/rss' },
  { id: 'coindesk', label: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/' },
];

export type Stage = 'new' | 'final' | 'migrated';

/** One pool as GeckoTerminal or DexScreener shows it, reduced to what the board keeps. */
export interface PoolInfo {
  mint: string;
  symbol: string;
  name: string;
  image: string;
  pool: string;
  dex: string;
  createdAt: string | null;
  priceUsd: number | null;
  mcapUsd: number | null;
  liquidityUsd: number | null;
  volM5: number | null;
  volH1: number | null;
  volH24: number | null;
  chgM5: number | null;
  chgH1: number | null;
  chgH24: number | null;
  buysH1: number | null;
  sellsH1: number | null;
  buyersH1: number | null;
  sellersH1: number | null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const rows = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x): x is Obj => typeof x === 'object' && x !== null) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
/** numbers arrive as numbers or as decimal strings ("0.00000034") */
export const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const int = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(n);
};
const iso = (v: unknown): string | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** A Solana mint address: base58, 32–44 characters. Anything else is not followed. */
export const isMint = (s: string): boolean => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

/**
 * Where a token is in its life, the way Axiom splits it into columns: still on a launch curve (pump.fun and the like),
 * close to the end of it (the curve completes near $60–70k), or migrated to a real pool.
 */
export const FINAL_STRETCH_MCAP = 30_000;
const LAUNCH_DEXES = /^(pump-?fun|pumpfun|moonshot|launchlab|raydium-launchlab|letsbonk|bonk-?fun|believe|boop|meteora-dbc)$/i;
export function stageOf(dex: string, mcapUsd: number | null): Stage {
  if (!LAUNCH_DEXES.test(dex)) return 'migrated';
  return (mcapUsd ?? 0) >= FINAL_STRETCH_MCAP ? 'final' : 'new';
}

/** GeckoTerminal pools (new_pools, trending_pools) with `include=base_token,dex`. */
export function parseGeckoPools(json: unknown): PoolInfo[] {
  const root = obj(json);
  const included = new Map<string, Obj>();
  for (const r of rows(root['included'])) included.set(`${str(r['type'])}:${str(r['id'])}`, obj(r['attributes']));
  const out: PoolInfo[] = [];
  for (const p of rows(root['data'])) {
    const a = obj(p['attributes']);
    const rel = obj(p['relationships']);
    const baseId = str(obj(obj(rel['base_token'])['data'])['id']);
    const dexId = str(obj(obj(rel['dex'])['data'])['id']);
    const token = included.get(`token:${baseId}`) ?? {};
    const mint = str(token['address']) || baseId.replace(/^solana_/, '');
    if (!isMint(mint) || mint === SOL_MINT) continue;
    const chg = obj(a['price_change_percentage']);
    const vol = obj(a['volume_usd']);
    const tx = obj(obj(a['transactions'])['h1']);
    const [symFromName] = str(a['name']).split(' / ');
    out.push({
      mint,
      symbol: str(token['symbol']) || symFromName || '',
      name: str(token['name']),
      image: str(token['image_url']).startsWith('https://') ? str(token['image_url']) : '',
      pool: str(a['address']),
      dex: dexId,
      createdAt: iso(a['pool_created_at']),
      priceUsd: num(a['base_token_price_usd']),
      mcapUsd: num(a['market_cap_usd']) ?? num(a['fdv_usd']),
      liquidityUsd: num(a['reserve_in_usd']),
      volM5: num(vol['m5']),
      volH1: num(vol['h1']),
      volH24: num(vol['h24']),
      chgM5: num(chg['m5']),
      chgH1: num(chg['h1']),
      chgH24: num(chg['h24']),
      buysH1: int(tx['buys']),
      sellsH1: int(tx['sells']),
      buyersH1: int(tx['buyers']),
      sellersH1: int(tx['sellers']),
    });
  }
  return out;
}

/** DexScreener pairs (`/tokens/v1/solana/a,b,c` or `/latest/dex/tokens/a`): the most liquid pair per token. */
export function parseDexPairs(json: unknown): PoolInfo[] {
  const list = Array.isArray(json) ? rows(json) : rows(obj(json)['pairs']);
  const best = new Map<string, { liq: number; info: PoolInfo }>();
  for (const p of list) {
    if (str(p['chainId']) !== 'solana') continue;
    const base = obj(p['baseToken']);
    const mint = str(base['address']);
    if (!isMint(mint) || mint === SOL_MINT) continue;
    const vol = obj(p['volume']);
    const chg = obj(p['priceChange']);
    const tx = obj(obj(p['txns'])['h1']);
    const created = num(p['pairCreatedAt']);
    const info: PoolInfo = {
      mint,
      symbol: str(base['symbol']),
      name: str(base['name']),
      image: str(obj(p['info'])['imageUrl']).startsWith('https://') ? str(obj(p['info'])['imageUrl']) : '',
      pool: str(p['pairAddress']),
      dex: str(p['dexId']),
      createdAt: created ? new Date(created).toISOString() : null,
      priceUsd: num(p['priceUsd']),
      mcapUsd: num(p['marketCap']) ?? num(p['fdv']),
      liquidityUsd: num(obj(p['liquidity'])['usd']),
      volM5: num(vol['m5']),
      volH1: num(vol['h1']),
      volH24: num(vol['h24']),
      chgM5: num(chg['m5']),
      chgH1: num(chg['h1']),
      chgH24: num(chg['h24']),
      buysH1: int(tx['buys']),
      sellsH1: int(tx['sells']),
      buyersH1: null,
      sellersH1: null,
    };
    const liq = info.liquidityUsd ?? 0;
    const had = best.get(mint);
    if (!had || liq > had.liq) best.set(mint, { liq, info });
  }
  return [...best.values()].map((b) => b.info);
}

/** DexScreener token profiles / boosts: Solana mints that paid for a profile or for boosts. */
export function parseDexListed(json: unknown): { mint: string; boosts: number; description: string }[] {
  return rows(json)
    .filter((r) => str(r['chainId']) === 'solana' && isMint(str(r['tokenAddress'])))
    .map((r) => ({ mint: str(r['tokenAddress']), boosts: int(r['totalAmount']) ?? int(r['amount']) ?? 0, description: str(r['description']).slice(0, 300) }));
}

/** What the rugcheck report says, reduced to the numbers the Axiom checklist reads. Percentages are 0..100. */
export interface SafetyReport {
  holders: number | null;
  /** top 10 holders together, pools and the launch curve left out */
  top10Pct: number | null;
  /** the two biggest holders, pools left out */
  top1Pct: number | null;
  top2Pct: number | null;
  devPct: number | null;
  /** holders the checker marks as insiders, together */
  insiderPct: number | null;
  /** wallets linked to each other (transfer networks): the bubble map */
  linkedPct: number | null;
  linkedNetworks: number;
  mintAuthority: boolean;
  freezeAuthority: boolean;
  rugged: boolean;
  /** risk lines of the checker: name and level (danger, warn, info) */
  risks: { name: string; level: string }[];
  launchpad: string;
  /** the wallet that launched the coin ('' when the checker does not say) */
  creator?: string;
}

export function parseRugcheck(json: unknown): SafetyReport | null {
  const r = obj(json);
  const token = obj(r['token']);
  const supply = num(token['supply']);
  if (!supply || supply <= 0) return null;
  const known = obj(r['knownAccounts']);
  const isPool = (owner: string, address: string) => {
    const k = obj(known[owner] ?? known[address]);
    return str(k['type']).toUpperCase() === 'AMM';
  };
  const holders = rows(r['topHolders'])
    .filter((h) => !isPool(str(h['owner']), str(h['address'])))
    .map((h) => ({ pct: num(h['pct']) ?? 0, insider: h['insider'] === true }))
    .sort((a, b) => b.pct - a.pct);
  const pctSum = (list: { pct: number }[]) => Math.round(list.reduce((s, h) => s + h.pct, 0) * 10) / 10;
  const nets = rows(r['insiderNetworks']);
  const linked = nets.reduce((s, n) => s + (num(n['currentHolding']) ?? 0), 0);
  const creatorBalance = num(r['creatorBalance']);
  return {
    holders: int(r['totalHolders']),
    top10Pct: holders.length ? pctSum(holders.slice(0, 10)) : null,
    top1Pct: holders[0] ? Math.round(holders[0].pct * 10) / 10 : null,
    top2Pct: holders[1] ? Math.round(holders[1].pct * 10) / 10 : null,
    devPct: creatorBalance === null ? null : Math.round((creatorBalance / supply) * 1000) / 10,
    insiderPct: holders.length ? pctSum(holders.filter((h) => h.insider)) : null,
    linkedPct: nets.length ? Math.round((linked / supply) * 1000) / 10 : 0,
    linkedNetworks: nets.length,
    mintAuthority: token['mintAuthority'] !== null && token['mintAuthority'] !== undefined,
    freezeAuthority: token['freezeAuthority'] !== null && token['freezeAuthority'] !== undefined,
    rugged: r['rugged'] === true,
    risks: rows(r['risks']).map((x) => ({ name: str(x['name']).slice(0, 80), level: str(x['level']) || 'info' })),
    launchpad: str(obj(r['launchpad'])['name']),
    creator: str(r['creator']),
  };
}

export interface MacroReading {
  fearGreed: number | null;
  fgLabel: string;
  totalCap: number | null;
  capChg24h: number | null;
  btcDom: number | null;
  solUsd: number | null;
}

export function parseFng(json: unknown): { value: number | null; label: string } {
  const d = rows(obj(json)['data'])[0] ?? {};
  return { value: int(d['value']), label: str(d['value_classification']) };
}

export function parseCgGlobal(json: unknown): { totalCap: number | null; capChg24h: number | null; btcDom: number | null } {
  const d = obj(obj(json)['data']);
  return { totalCap: num(obj(d['total_market_cap'])['usd']), capChg24h: num(d['market_cap_change_percentage_24h_usd']), btcDom: num(obj(d['market_cap_percentage'])['btc']) };
}

export function parseJupPrice(json: unknown, mint: string): number | null {
  return num(obj(obj(json)[mint])['usdPrice']);
}

export interface NewsItem {
  extId: string;
  title: string;
  url: string;
  summary: string;
  postedAt: string | null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
const plain = (s: string, max: number) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#?\w+);/g, (m, e: string) => ENTITIES[e] ?? (e.startsWith('#') ? String.fromCodePoint(Number(e.slice(1)) || 32) : m))
    // escaped markup becomes markup after the first decode: strip it once more
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
const tag = (block: string, name: string): string => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m ? m[1]!.trim() : '';
};

/** An RSS 2.0 feed: title, link, description, guid, pubDate. Only http(s) links are kept. */
export function parseRss(body: string): NewsItem[] {
  const items = body.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  return items.flatMap((item) => {
    const title = plain(tag(item, 'title'), 240);
    const url = plain(tag(item, 'link'), 600);
    if (!title || !/^https?:\/\//.test(url)) return [];
    return [{ extId: plain(tag(item, 'guid'), 300) || url, title, url, summary: plain(tag(item, 'description'), 400), postedAt: iso(plain(tag(item, 'pubDate'), 60)) }];
  });
}

/** A candle: open time (ms) and prices in USD, volume in USD. */
export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/** GeckoTerminal OHLCV (`ohlcv_list`: [seconds, open, high, low, close, volume], newest first) → oldest first. */
export function parseOhlcv(json: unknown): Candle[] {
  const list = obj(obj(obj(json)['data'])['attributes'])['ohlcv_list'];
  if (!Array.isArray(list)) return [];
  const out: Candle[] = [];
  for (const r of list) {
    if (!Array.isArray(r) || r.length < 6) continue;
    const [t, o, h, l, c, v] = r.map((x) => Number(x));
    if (![t, o, h, l, c, v].every((x) => Number.isFinite(x)) || o! <= 0 || c! <= 0) continue;
    out.push({ t: t! * 1000, o: o!, h: Math.max(h!, o!, c!), l: Math.max(0, Math.min(l!, o!, c!)), c: c!, v: Math.max(0, v!) });
  }
  return out.sort((a, b) => a.t - b.t);
}
