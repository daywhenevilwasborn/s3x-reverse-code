import { onDomain } from '@shared/text';
import type { Clock } from '@main/core/clock';
import type { HttpFetch } from '@main/core/context';
import { decodeEntities, stripTags } from './html';
import { withinTime } from './within-time';

/**
 * Search on the open web without a key: the public results pages of DuckDuckGo, Brave and Bing, one polite request at a
 * time. The lead finder, the agents' research, the system's scout and the front office all search through here.
 */

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

/** The results of the public DuckDuckGo page: title, real address (the redirect unwrapped), snippet. */
export function parseSearch(html: string, limit = 10): SearchHit[] {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const blocks = html.split(/class="result(?:\s|")/).slice(1);
  for (const b of blocks) {
    const a = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b);
    if (!a) continue;
    let url = decodeEntities(a[1]!);
    try {
      const u = new URL(url, 'https://duckduckgo.com');
      url = u.searchParams.get('uddg') ?? u.toString();
    } catch {
      continue;
    }
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js|ad_provider|ad_domain/.test(url) || seen.has(url)) continue;
    seen.add(url);
    const sn = /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/.exec(b);
    hits.push({ title: stripTags(a[2]!), url, snippet: sn ? stripTags(sn[1]!).slice(0, 300) : '' });
    if (hits.length >= limit) break;
  }
  return hits;
}

/** Bing wraps result links into /ck/a?…&u=a1<base64url>: the real address is decoded from `u`. */
export function bingTarget(href: string): string {
  try {
    const u = new URL(decodeEntities(href), 'https://www.bing.com');
    if (onDomain(u.href, 'bing.com') && u.pathname.startsWith('/ck/')) {
      const v = u.searchParams.get('u') ?? '';
      const b64 = v.replace(/^a1/, '').replace(/-/g, '+').replace(/_/g, '/');
      const real = Buffer.from(b64 + '='.repeat((4 - (b64.length % 4)) % 4), 'base64').toString('utf8');
      return /^https?:\/\//.test(real) ? real : '';
    }
    return /^https?:\/\//.test(u.toString()) ? u.toString() : '';
  } catch {
    return '';
  }
}

export function parseBing(html: string, limit = 10): SearchHit[] {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  for (const b of html.split('class="b_algo"').slice(1)) {
    const h = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b);
    if (!h) continue;
    const url = bingTarget(h[1]!);
    if (!url || seen.has(url) || onDomain(url, 'bing.com')) continue;
    seen.add(url);
    const p = /<p[^>]*>([\s\S]*?)<\/p>/.exec(b);
    hits.push({ title: stripTags(h[2]!), url, snippet: p ? stripTags(p[1]!).slice(0, 300) : '' });
    if (hits.length >= limit) break;
  }
  return hits;
}

/** The results of DuckDuckGo's light page (lite.duckduckgo.com): same addresses, a plainer table. */
export function parseDdgLite(html: string, limit = 10): SearchHit[] {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const links = [...html.matchAll(/<a[^>]*href="([^"]+)"[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/g)];
  links.forEach((m, i) => {
    if (hits.length >= limit) return;
    let url = decodeEntities(m[1]!);
    try {
      const u = new URL(url, 'https://duckduckgo.com');
      url = u.searchParams.get('uddg') ?? u.toString();
    } catch {
      return;
    }
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js|ad_provider|ad_domain/.test(url) || seen.has(url)) return;
    seen.add(url);
    // the snippet row lies between this link and the next one
    const tail = html.slice(m.index! + m[0].length, links[i + 1]?.index ?? html.length);
    const sn = /class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/.exec(tail);
    hits.push({ title: stripTags(m[2]!), url, snippet: sn ? stripTags(sn[1]!).slice(0, 300) : '' });
  });
  return hits;
}

/**
 * The web results of Brave Search's public page. Its links go through its own redirect (/go/v1/…), so the real addresses
 * are read from the page's data (`title:"…",url:"https://…"`, then the description), in the order of the results.
 */
export function parseBrave(html: string, limit = 10): SearchHit[] {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const unq = (v: string): string => decodeEntities(v.replace(/\\u002F/g, '/').replace(/\\"/g, '"').replace(/<[^>]+>/g, ''));
  for (const m of html.matchAll(/title:"((?:[^"\\]|\\.){3,300})",url:"(https?:\/\/[^"]+)"/g)) {
    const url = unq(m[2]!);
    if (seen.has(url) || /^https?:\/\/([^/]*\.)?brave\.com\//.test(url)) continue;
    seen.add(url);
    const d = /description:"((?:[^"\\]|\\.){0,600})"/.exec(html.slice(m.index! + m[0].length, m.index! + m[0].length + 1500));
    hits.push({ title: stripTags(unq(m[1]!)), url, snippet: d ? stripTags(unq(d[1]!)).slice(0, 300) : '' });
    if (hits.length >= limit) break;
  }
  return hits;
}

const STOP = new Set(['what', 'with', 'from', 'that', 'this', 'your', 'have', 'best', 'most', 'when', 'into', 'about', 'which', 'their', 'there', 'jest', 'oraz', 'dla', 'jak', 'что', 'как', 'для', 'это']);
/** The words of a query a related page must share: four letters or more, the common ones dropped. */
export function queryWords(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4 && !STOP.has(w)))];
}

/**
 * Keeps the hits that are about the query: each shares at least one of its words (title, address or snippet).
 * on a captcha the search fell back to Bing, which answers programs with pages about anything (Cambly lessons for
 * «cold email deliverability», lawyers in Lake Mary for the system's scout) — the scout came back empty, the researcher
 * could build on noise. When less than a third of an answer is related, the engine did not answer: the next one is asked.
 */
export function related(hits: SearchHit[], query: string): SearchHit[] {
  const words = queryWords(query);
  if (words.length === 0) return hits;
  return hits.filter((h) => {
    const text = `${h.title} ${h.url} ${h.snippet}`.toLowerCase();
    return words.some((w) => text.includes(w));
  });
}

type Engine = 'ddg' | 'ddg-lite' | 'brave' | 'bing';
/** after a captcha or a refusal an engine rests instead of being asked again and again */
const restUntil: Record<Engine, number> = { ddg: 0, 'ddg-lite': 0, brave: 0, bing: 0 };
/**
 * A polite pace: one request to an engine at a time and a pause between them, across the whole app (the lead finder,
 * the agents' research, the system's scout and the front office all search). Asking in bursts is what brings the
 * captcha; the captcha itself is never solved or worked around — the engine rests and another one is asked.
 */
const GAP_MS: Record<Engine, number> = { ddg: 4000, 'ddg-lite': 4000, brave: 6000, bing: 4000 };
const lastAt: Record<Engine, number> = { ddg: 0, 'ddg-lite': 0, brave: 0, bing: 0 };
const queue: Record<Engine, Promise<void>> = { ddg: Promise.resolve(), 'ddg-lite': Promise.resolve(), brave: Promise.resolve(), bing: Promise.resolve() };
/** Waits for this engine's turn; the pause runs on `clock` (the app's clock waits for real, a test clock does not). */
export async function politeTurn(engine: Engine, clock: Clock, gap = GAP_MS[engine]): Promise<void> {
  const turn = queue[engine].then(async () => {
    const left = lastAt[engine] + gap - clock.now().getTime();
    if (left > 0) await clock.wait(Math.min(left, gap));
    lastAt[engine] = clock.now().getTime();
  });
  queue[engine] = turn.catch(() => undefined);
  return turn;
}
/** an engine said captcha / too many requests: it rests for half an hour */
export const restEngine = (engine: Engine, ms = 30 * 60_000): void => {
  restUntil[engine] = Date.now() + ms;
};
export const engineResting = (engine: Engine): boolean => Date.now() < restUntil[engine];
/** Some engine refused lately: an empty answer now does not mean that nothing exists. */
export const searchRests = (): boolean => (Object.keys(restUntil) as Engine[]).some(engineResting);
const REFUSED = /captcha|HTTP 202|HTTP 429|HTTP 403|anomaly/i;

async function searchBing(http: HttpFetch, query: string, lang: 'en' | 'pl' | 'ru', limit: number): Promise<SearchHit[]> {
  const mkt = lang === 'pl' ? 'pl-PL' : lang === 'ru' ? 'ru-RU' : 'en-US';
  const q = new URLSearchParams({ q: query, setlang: mkt.slice(0, 2), mkt }).toString();
  const res = await http(`https://www.bing.com/search?${q}`, { headers: { 'user-agent': UA, 'accept-language': `${mkt},${mkt.slice(0, 2)};q=0.9,en;q=0.5` }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`bing HTTP ${res.status}`);
  const html = await res.text();
  return withinTime(() => parseBing(html, limit));
}

async function searchDdgLite(http: HttpFetch, query: string, lang: 'en' | 'pl' | 'ru', limit: number): Promise<SearchHit[]> {
  const kl = lang === 'pl' ? 'pl-pl' : lang === 'ru' ? 'ru-ru' : 'us-en';
  const res = await http(`https://lite.duckduckgo.com/lite/?${new URLSearchParams({ q: query, kl }).toString()}`, {
    headers: { 'user-agent': UA, 'accept-language': lang === 'pl' ? 'pl-PL,pl;q=0.9,en;q=0.5' : lang === 'ru' ? 'ru-RU,ru;q=0.9,en;q=0.5' : 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok || res.status === 202) throw new Error(`search HTTP ${res.status}`);
  const html = await res.text();
  if (/anomaly|captcha/i.test(html) && !/result-link/.test(html)) throw new Error('the search engine asked for a captcha');
  return withinTime(() => parseDdgLite(html, limit));
}

async function searchBrave(http: HttpFetch, query: string, lang: 'en' | 'pl' | 'ru', limit: number): Promise<SearchHit[]> {
  const res = await http(`https://search.brave.com/search?${new URLSearchParams({ q: query, source: 'web' }).toString()}`, {
    headers: { 'user-agent': UA, 'accept-language': lang === 'pl' ? 'pl-PL,pl;q=0.9,en;q=0.5' : lang === 'ru' ? 'ru-RU,ru;q=0.9,en;q=0.5' : 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`search HTTP ${res.status}`);
  const html = await res.text();
  if (/captcha/i.test(html) && !/,url:"https?:/.test(html)) throw new Error('the search engine asked for a captcha');
  return withinTime(() => parseBrave(html, limit));
}

/**
 * DuckDuckGo first, then its light page, then Brave, then Bing; each answer must be about the query (related), or the
 * next engine is asked. Each hit says nothing about which engine found it.
 */
export async function webSearch(http: HttpFetch, clock: Clock, query: string, lang: 'en' | 'pl' | 'ru' = 'en', limit = 8): Promise<SearchHit[]> {
  const engines: [Engine, typeof searchDdg][] = [
    ['ddg', searchDdg],
    ['ddg-lite', searchDdgLite],
    ['brave', searchBrave],
    ['bing', searchBing],
  ];
  let last: unknown = null;
  let best: SearchHit[] = [];
  for (const [name, run] of engines) {
    if (engineResting(name)) continue;
    try {
      await politeTurn(name, clock);
      const raw = await run(http, query, lang, limit + 4);
      const hits = related(raw, query).slice(0, limit);
      // an answer about the question: at least a third of what came is about it (Bing's noise gives none)
      if (hits.length && hits.length * 3 >= Math.min(raw.length, limit)) return hits;
      if (hits.length > best.length) best = hits;
    } catch (e) {
      last = e;
      if (REFUSED.test(e instanceof Error ? e.message : String(e))) restEngine(name);
    }
  }
  if (best.length) return best;
  if (last) throw last instanceof Error ? last : new Error(String(last));
  return [];
}

async function searchDdg(http: HttpFetch, query: string, lang: 'en' | 'pl' | 'ru', limit: number): Promise<SearchHit[]> {
  const kl = lang === 'pl' ? 'pl-pl' : lang === 'ru' ? 'ru-ru' : 'us-en';
  const q = new URLSearchParams({ q: query, kl }).toString();
  const res = await http(`https://html.duckduckgo.com/html/?${q}`, {
    headers: { 'user-agent': UA, 'accept-language': lang === 'pl' ? 'pl-PL,pl;q=0.9,en;q=0.5' : lang === 'ru' ? 'ru-RU,ru;q=0.9,en;q=0.5' : 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok || res.status === 202) throw new Error(`search HTTP ${res.status}`);
  const html = await res.text();
  if (/anomaly|captcha/i.test(html) && !html.includes('result__a')) throw new Error('the search engine asked for a captcha: try later or rephrase');
  return parseSearch(html, limit);
}
