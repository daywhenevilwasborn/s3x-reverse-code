import type { Finding } from './contract';

/**
 * The deep check of a whole site: pure helpers so they can be tested without the network.
 * - what each page says about itself (title, description, noindex)
 * - addresses listed in a sitemap
 * - problems that only show across pages (the same title on many pages)
 * - the PageSpeed Insights answer turned into findings
 */

export interface PageMeta {
  url: string;
  title: string;
  desc: string;
  noindex: boolean;
}

const decode = (s: string): string =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

function metaContent(html: string, name: string): string {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const n = /\bname\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (n?.toLowerCase() !== name) continue;
    return decode(/\bcontent\s*=\s*"([^"]*)"|\bcontent\s*=\s*'([^']*)'/i.exec(tag)?.slice(1).find((x) => x !== undefined) ?? '');
  }
  return '';
}

export function pageMeta(html: string, url: string, robotsHeader = ''): PageMeta {
  const head = html.slice(0, 200_000);
  const title = decode(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? '');
  const robots = `${metaContent(head, 'robots')} ${robotsHeader}`.toLowerCase();
  return { url, title, desc: metaContent(head, 'description'), noindex: robots.includes('noindex') };
}

/** <loc> entries of a sitemap; `nested` holds child sitemaps of a sitemap index. */
export function sitemapLocs(xml: string): { pages: string[]; nested: string[] } {
  const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decode(m[1]!));
  return /<sitemapindex/i.test(xml) ? { pages: [], nested: locs } : { pages: locs, nested: [] };
}

/** The same title or description on several pages: Google cannot tell them apart and picks one. */
export function crossPage(pages: PageMeta[]): Finding[] {
  const out: Finding[] = [];
  const indexable = pages.filter((p) => !p.noindex);
  const groups = (key: (p: PageMeta) => string) => {
    const map = new Map<string, string[]>();
    for (const p of indexable) {
      const k = key(p).toLowerCase();
      if (!k) continue;
      map.set(k, [...(map.get(k) ?? []), p.url]);
    }
    return [...map.entries()].filter(([, urls]) => urls.length > 1);
  };
  for (const [title, urls] of groups((p) => p.title)) out.push({ ruleId: 'seo.title.duplicate', where: urls[0]!, count: urls.length, snippet: `«${title.slice(0, 60)}» на ${urls.length} стр.: ${urls.slice(0, 3).map(short).join(', ')}` });
  for (const [, urls] of groups((p) => p.desc)) out.push({ ruleId: 'seo.desc.duplicate', where: urls[0]!, count: urls.length, snippet: `одно описание на ${urls.length} стр.: ${urls.slice(0, 3).map(short).join(', ')}` });
  return out;
}

/** Pages the sitemap offers to Google that answer with an error or ask not to be indexed. */
export function sitemapProblems(listed: string[], crawled: PageMeta[], broken: { url: string; status: number }[]): Finding[] {
  const out: Finding[] = [];
  const set = new Set(listed.map(norm));
  const bad = broken.filter((b) => set.has(norm(b.url)));
  if (bad.length) out.push({ ruleId: 'seo.sitemap.broken', where: bad[0]!.url, count: bad.length, snippet: bad.slice(0, 3).map((b) => `${b.status || 'нет ответа'} ${short(b.url)}`).join(' · ') });
  const hidden = crawled.filter((p) => p.noindex && set.has(norm(p.url)));
  if (hidden.length) out.push({ ruleId: 'seo.sitemap.noindex', where: hidden[0]!.url, count: hidden.length, snippet: hidden.slice(0, 3).map((p) => short(p.url)).join(', ') });
  return out;
}

const norm = (u: string): string => u.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
const short = (u: string): string => {
  try {
    const x = new URL(u);
    return (x.pathname + x.search).slice(0, 50) || '/';
  } catch {
    return u.slice(0, 50);
  }
};

/** PageSpeed Insights v5, mobile. Free, no key needed for occasional checks. */
export const psiUrl = (url: string): string =>
  `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=mobile&category=performance&category=seo&category=accessibility&category=best-practices`;

interface PsiJson {
  lighthouseResult?: {
    categories?: Record<string, { score?: number | null }>;
    audits?: Record<string, { numericValue?: number }>;
  };
}

/** Lighthouse thresholds as web.dev publishes them (good / needs improvement / poor). */
export function psiFindings(json: unknown, url: string): Finding[] {
  const lh = (json as PsiJson)?.lighthouseResult;
  if (!lh?.categories) return [];
  const out: Finding[] = [];
  const pct = (k: string): number | null => {
    const s = lh.categories?.[k]?.score;
    return typeof s === 'number' ? Math.round(s * 100) : null;
  };
  const num = (k: string): number | null => {
    const v = lh.audits?.[k]?.numericValue;
    return typeof v === 'number' ? v : null;
  };
  const perf = pct('performance');
  if (perf !== null && perf < 50) out.push({ ruleId: 'perf.psi.low', where: url, count: 1, snippet: `Performance ${perf}/100 (телефон)` });
  else if (perf !== null && perf < 90) out.push({ ruleId: 'perf.psi.mid', where: url, count: 1, snippet: `Performance ${perf}/100 (телефон)` });
  const lcp = num('largest-contentful-paint');
  if (lcp !== null && lcp > 2500) out.push({ ruleId: 'perf.psi.lcp', where: url, count: 1, snippet: `LCP ${(lcp / 1000).toFixed(1)} с (норма до 2.5 с)` });
  const cls = num('cumulative-layout-shift');
  if (cls !== null && cls > 0.1) out.push({ ruleId: 'perf.psi.cls', where: url, count: 1, snippet: `CLS ${cls.toFixed(2)} (норма до 0.1)` });
  const tbt = num('total-blocking-time');
  if (tbt !== null && tbt > 200) out.push({ ruleId: 'perf.psi.tbt', where: url, count: 1, snippet: `TBT ${Math.round(tbt)} мс (норма до 200 мс)` });
  const seo = pct('seo');
  if (seo !== null && seo < 90) out.push({ ruleId: 'seo.psi.low', where: url, count: 1, snippet: `SEO ${seo}/100 по Lighthouse` });
  const a11y = pct('accessibility');
  if (a11y !== null && a11y < 90) out.push({ ruleId: 'a11y.psi.low', where: url, count: 1, snippet: `Accessibility ${a11y}/100 по Lighthouse` });
  return out;
}
