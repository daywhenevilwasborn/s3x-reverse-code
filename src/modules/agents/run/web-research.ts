import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Clock } from '@main/core/clock';
import type { HttpFetch } from '@main/core/context';

/**
 * Research on the open web for the agents (a question → many real sources → a report in
 * blocks, every claim tied to a numbered source). Two tools: a search (the public DuckDuckGo results page, the same way
 * the lead finder looks for sites) and a reader (one public page → its title and readable text).
 *
 * Safety: only http(s) on the public internet. Local and private addresses are refused before any request (and again
 * after redirects), so an agent can never be used to read the owner's own machine or network. Sizes and time are capped.
 */

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export interface PageText {
  url: string;
  title: string;
  text: string;
  /** there is more text after this part */
  cut: boolean;
  /** characters of the whole readable text */
  total: number;
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const MAX_BYTES = 2_000_000;
export const PAGE_CHARS = 7000;

const decode = (s: string): string =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)));

const strip = (html: string): string => decode(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** A private, loopback, link-local or otherwise non-public address (v4 and v6). */
export function privateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x === '::1' || x === '::') return true;
    if (x.startsWith('::ffff:')) return privateAddress(x.slice(7));
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x);
  }
  return true;
}

/** Throws unless the address is public http(s). The host is resolved, so a name pointing to a private address is refused too. */
export async function assertPublicUrl(raw: string, resolve: (host: string) => Promise<string[]> = defaultResolve): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('not a valid address');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('only http(s) addresses');
  if (u.username || u.password) throw new Error('addresses with a login are not read');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(host)) throw new Error('local addresses are closed');
  const ips = isIP(host) ? [host] : await resolve(host);
  if (ips.length === 0) throw new Error('the host does not resolve');
  if (ips.some(privateAddress)) throw new Error('private network addresses are closed');
  return u;
}

async function defaultResolve(host: string): Promise<string[]> {
  const all = await lookup(host, { all: true });
  return all.map((a) => a.address);
}

/** The results of the public DuckDuckGo page: title, real address (the redirect unwrapped), snippet. */
export function parseSearch(html: string, limit = 10): SearchHit[] {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const blocks = html.split(/class="result(?:\s|")/).slice(1);
  for (const b of blocks) {
    const a = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b);
    if (!a) continue;
    let url = decode(a[1]!);
    try {
      const u = new URL(url, 'https://duckduckgo.com');
      url = u.searchParams.get('uddg') ?? u.toString();
    } catch {
      continue;
    }
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js|ad_provider|ad_domain/.test(url) || seen.has(url)) continue;
    seen.add(url);
    const sn = /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/.exec(b);
    hits.push({ title: strip(a[2]!), url, snippet: sn ? strip(sn[1]!).slice(0, 300) : '' });
    if (hits.length >= limit) break;
  }
  return hits;
}

/** Bing wraps result links into /ck/a?…&u=a1<base64url>: the real address is decoded from `u`. */
export function bingTarget(href: string): string {
  try {
    const u = new URL(decode(href), 'https://www.bing.com');
    if (u.hostname.endsWith('bing.com') && u.pathname.startsWith('/ck/')) {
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
    if (!url || seen.has(url) || /bing\.com|microsoft\.com\/en-us\/bing/.test(new URL(url).hostname)) continue;
    seen.add(url);
    const p = /<p[^>]*>([\s\S]*?)<\/p>/.exec(b);
    hits.push({ title: strip(h[2]!), url, snippet: p ? strip(p[1]!).slice(0, 300) : '' });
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
    let url = decode(m[1]!);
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
    hits.push({ title: strip(m[2]!), url, snippet: sn ? strip(sn[1]!).slice(0, 300) : '' });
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
  const unq = (v: string): string => decode(v.replace(/\\u002F/g, '/').replace(/\\"/g, '"').replace(/<[^>]+>/g, ''));
  for (const m of html.matchAll(/title:"((?:[^"\\]|\\.){3,300})",url:"(https?:\/\/[^"]+)"/g)) {
    const url = unq(m[2]!);
    if (seen.has(url) || /^https?:\/\/([^/]*\.)?brave\.com\//.test(url)) continue;
    seen.add(url);
    const d = /description:"((?:[^"\\]|\\.){0,600})"/.exec(html.slice(m.index! + m[0].length, m.index! + m[0].length + 1500));
    hits.push({ title: strip(unq(m[1]!)), url, snippet: d ? strip(unq(d[1]!)).slice(0, 300) : '' });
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
const REFUSED = /captcha|HTTP 202|HTTP 429|HTTP 403|anomaly/i;

async function searchBing(http: HttpFetch, query: string, lang: 'en' | 'pl' | 'ru', limit: number): Promise<SearchHit[]> {
  const mkt = lang === 'pl' ? 'pl-PL' : lang === 'ru' ? 'ru-RU' : 'en-US';
  const q = new URLSearchParams({ q: query, setlang: mkt.slice(0, 2), mkt }).toString();
  const res = await http(`https://www.bing.com/search?${q}`, { headers: { 'user-agent': UA, 'accept-language': `${mkt},${mkt.slice(0, 2)};q=0.9,en;q=0.5` }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`bing HTTP ${res.status}`);
  return parseBing(await res.text(), limit);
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
  return parseDdgLite(html, limit);
}

async function searchBrave(http: HttpFetch, query: string, lang: 'en' | 'pl' | 'ru', limit: number): Promise<SearchHit[]> {
  const res = await http(`https://search.brave.com/search?${new URLSearchParams({ q: query, source: 'web' }).toString()}`, {
    headers: { 'user-agent': UA, 'accept-language': lang === 'pl' ? 'pl-PL,pl;q=0.9,en;q=0.5' : lang === 'ru' ? 'ru-RU,ru;q=0.9,en;q=0.5' : 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`search HTTP ${res.status}`);
  const html = await res.text();
  if (/captcha/i.test(html) && !/,url:"https?:/.test(html)) throw new Error('the search engine asked for a captcha');
  return parseBrave(html, limit);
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

/** The readable part of a page: no scripts, styles, menus, headers, footers, forms; paragraphs kept apart. */
/**
 * Docs sites put a note for AI agents at the top of every page, hidden from people («Fetch the complete documentation
 * index at …/llms.txt. Use this file to discover all available pages before exploring further.»). It is a pointer, not
 * content, and it reads like an order: the system's scout refused the official Claude Code changelog for it.
 * Only that note goes; any other request to an AI in a page stays, for the agents' own rules to see.
 */
export function withoutAgentNote(html: string): string {
  return html
    .replace(/<(blockquote|div|section|aside|p)\b[^>]*\bdata-agent-docs-index\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/fetch the complete documentation index at:?(?:\s|<!--[\s\S]*?-->|<[^>]+>)*[^\s<]*llms(?:-full)?\.txt(?:<\/a>)?/gi, ' ')
    .replace(/use this file to discover all available pages before exploring further\.?/gi, ' ');
}

export function readableText(html: string): { title: string; text: string } {
  const title = strip(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '');
  html = withoutAgentNote(html);
  const body = (/<(main|article)[^>]*>([\s\S]*?)<\/\1>/i.exec(html)?.[2] ?? /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html)
    .replace(/<(script|style|noscript|svg|nav|header|footer|form|aside|iframe|template)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/h[1-6]|\/li|\/tr|\/div|\/section|\/blockquote)[^>]*>/gi, '\n')
    .replace(/<h([1-6])[^>]*>/gi, '\n## ');
  const text = decode(body.replace(/<[^>]+>/g, ' '))
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  return { title, text };
}

/** One part of a page's readable text, from `offset`. */
export const pagePart = (text: string, offset = 0, size = PAGE_CHARS): Pick<PageText, 'text' | 'cut' | 'total'> => ({ text: text.slice(offset, offset + size), cut: text.length > offset + size, total: text.length });

export async function webRead(http: HttpFetch, raw: string, resolve?: (host: string) => Promise<string[]>, offset = 0, size = PAGE_CHARS): Promise<PageText> {
  let current = await assertPublicUrl(raw, resolve);
  let res: Response | null = null;
  // redirects are followed by hand, so every hop is checked against the private-network rule
  for (let hop = 0; hop < 5; hop += 1) {
    res = await http(current.toString(), { redirect: 'manual', headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,text/plain;q=0.8' }, signal: AbortSignal.timeout(12_000) });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      current = await assertPublicUrl(new URL(loc, current).toString(), resolve);
      continue;
    }
    break;
  }
  if (!res) throw new Error('no response');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') ?? '';
  if (!/text\/html|text\/plain|application\/xhtml/i.test(type)) throw new Error(`not a text page (${type || 'unknown type'})`);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > MAX_BYTES) throw new Error('the page is too large');
  const buf = await res.arrayBuffer();
  const html = new TextDecoder('utf-8', { fatal: false }).decode(buf.byteLength > MAX_BYTES ? buf.slice(0, MAX_BYTES) : buf);
  const { title, text } = /text\/plain/i.test(type) ? { title: '', text: withoutAgentNote(html) } : readableText(html);
  return { url: current.toString(), title, ...pagePart(text, offset, size) };
}

const IMAGE_BYTES = 4_000_000;

/**
 * A picture for a report on screen, fetched here in the main process (the window may load nothing from the web by its
 * own policy) and handed back as a data URL. Same private-network rule as webRead, images only, at most 4 MB.
 */
export async function webImage(http: HttpFetch, raw: string, resolve?: (host: string) => Promise<string[]>): Promise<string> {
  let current = await assertPublicUrl(raw, resolve);
  let res: Response | null = null;
  for (let hop = 0; hop < 5; hop += 1) {
    res = await http(current.toString(), { redirect: 'manual', headers: { 'user-agent': UA, accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9' }, signal: AbortSignal.timeout(12_000) });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      current = await assertPublicUrl(new URL(loc, current).toString(), resolve);
      continue;
    }
    break;
  }
  if (!res) throw new Error('no response');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(type)) throw new Error(`not a picture (${type || 'unknown type'})`);
  if (Number(res.headers.get('content-length') ?? 0) > IMAGE_BYTES) throw new Error('the picture is too large');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > IMAGE_BYTES) throw new Error('the picture is too large');
  return `data:${type};base64,${buf.toString('base64')}`;
}
