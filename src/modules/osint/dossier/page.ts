import { readCappedText } from '@main/web/body';
import { stripTags } from '@main/web/html';
import { openPublic } from '@main/web/open';
import type { Platform } from '@main/core/context';
import { assertPublicUrl, type Resolve } from '@main/web/public-address';
import { UA } from '@main/web/search';
import { withinTime } from '@main/web/within-time';
import type { FeedDeps } from '../feeds/common';
import { registrable, validNip } from './recognise';

/** What a firm's own site says about itself: its title, its numbers in the registers, how to write to it, what it runs on. */
export interface SiteWords {
  url: string;
  title: string;
  nip: string[];
  krs: string[];
  vat: string[];
  mails: string[];
  social: string[];
  tech: string[];
}

const PAGE_BYTES = 2_500_000;
/** pages after the front one: the contact page and the terms are where a firm names itself */
const PAGES_MAX = 3;
const TELLING = /kontakt|contact|impressum|imprint|regulamin|terms|warunki|o-nas|about|o-firmie|polityka|privacy/i;

const TECH: [RegExp, string][] = [
  [/wp-content|wp-includes/i, 'WordPress'],
  [/woocommerce/i, 'WooCommerce'],
  [/cdn\.shopify\.com/i, 'Shopify'],
  [/static\.wixstatic\.com|wix\.com/i, 'Wix'],
  [/squarespace\.com|squarespace-cdn/i, 'Squarespace'],
  [/website-files\.com|webflow\.js/i, 'Webflow'],
  [/prestashop/i, 'PrestaShop'],
  [/shoper\.pl|dcsaascdn/i, 'Shoper'],
  [/idosell|iai-shop/i, 'IdoSell'],
  [/tildacdn|tilda\.ws/i, 'Tilda'],
  [/\/_next\/static/i, 'Next.js'],
  [/\/media\/jui\/|joomla/i, 'Joomla'],
  [/drupal-settings-json|\/sites\/default\/files/i, 'Drupal'],
  [/multiscreensite|dudaone|cdn-website\.com/i, 'Duda'],
  [/googletagmanager\.com/i, 'Google Tag Manager'],
];

const SOCIAL = /https?:\/\/(?:www\.)?(?:facebook|instagram|linkedin|youtube|tiktok|x)\.com\/(?!sharer|share|intent|plugins|tr\b|embed|watch)[\w.@/-]{2,80}/gi;

const uniq = (list: Iterable<string>, max: number): string[] => [...new Set(list)].slice(0, max);
const found = (re: RegExp, text: string): string[] => [...text.matchAll(re)].map((m) => m[1]!);

/** The numbers of the registers a text names. */
export function numbersIn(text: string): Pick<SiteWords, 'nip' | 'krs' | 'vat'> {
  return {
    nip: uniq(found(/\bNIP\b[\s:.#№]{0,4}(?:PL)?\s?(\d{3}[\s-]?\d{2,3}[\s-]?\d{2}[\s-]?\d{2,3})\b/gi, text).map((n) => n.replace(/\D/g, '')).filter(validNip), 3),
    krs: uniq(found(/\bKRS\b[^\d]{0,20}(\d{10})\b/gi, text), 3),
    vat: uniq(found(/\b((?:DE|AT|CZ|SK|LT|LV|EE|NL|FR|IT|ES|BE)\s?[0-9A-Z]{2}\s?\d{3}\s?\d{3}(?:\s?[0-9B]{1,4})?)\b/g, text).map((v) => v.replace(/\s/g, '')), 3),
  };
}

/** Reads one page's code; pure, so the tests give it made-up pages. */
export function wordsOf(html: string, host: string): Omit<SiteWords, 'url'> {
  const text = stripTags(html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' '));
  const own = registrable(host).root;
  const mails = (html.match(/[\w.+-]{1,40}@[a-z0-9-]{1,40}(?:\.[a-z0-9-]{1,30}){1,3}/gi) ?? []).map((m) => m.toLowerCase());
  return {
    title: stripTags(/<title[^>]*>([\s\S]{0,400}?)<\/title>/i.exec(html)?.[1] ?? '').slice(0, 200),
    ...numbersIn(text),
    // an address on someone else's domain is a web designer's or a map's more often than the firm's
    mails: uniq(mails.filter((m) => m.endsWith(`@${own}`) && !/\.(?:png|jpe?g|webp|gif|svg)$/.test(m)), 5),
    social: uniq((html.match(SOCIAL) ?? []).map((s) => s.replace(/\/+$/, '')), 6),
    tech: TECH.filter(([re]) => re.test(html)).map(([, name]) => name),
  };
}

/** The addresses on the same site that look like a contact page, terms or «about us», the most telling first. */
export function tellingPages(html: string, base: string): string[] {
  const out = new Map<string, number>();
  const host = new URL(base).hostname;
  const here = base.replace(/#.*$/, '');
  for (const m of html.matchAll(/<a\b[^>]{0,600}?href\s*=\s*["']([^"']{1,300})["']/gi)) {
    let url: URL;
    try {
      url = new URL(m[1]!, base);
    } catch {
      continue;
    }
    if (url.hostname !== host || !/^https?:$/.test(url.protocol) || !TELLING.test(url.pathname) || /\.(?:pdf|docx?|jpe?g|png|zip)$/i.test(url.pathname)) continue;
    url.hash = '';
    if (url.toString() === here) continue; // a link to a part of the page already read
    const rank = /kontakt|contact|impressum|imprint/i.test(url.pathname) ? 0 : /regulamin|terms|warunki/i.test(url.pathname) ? 1 : 2;
    if (!out.has(url.toString())) out.set(url.toString(), rank);
  }
  return [...out].sort((a, b) => a[1] - b[1]).slice(0, PAGES_MAX).map(([url]) => url);
}

async function open(deps: FeedDeps, url: string, resolve?: Resolve): Promise<{ html: string; url: string }> {
  const { res, url: at } = await openPublic(deps.http, url, { 'user-agent': UA, accept: 'text/html', 'accept-language': 'pl,en;q=0.8' }, resolve);
  return { html: await readCappedText(res, PAGE_BYTES), url: at };
}

interface Page {
  html: string;
  url: string;
}

/** The front page and the telling ones after it, asked for plainly. */
async function plain(deps: FeedDeps, host: string, resolve?: Resolve): Promise<Page[]> {
  const front = await open(deps, `https://${host}/`, resolve).catch(() => open(deps, `http://${host}/`, resolve));
  const more = withinTime(() => tellingPages(front.html, front.url));
  const rest = await Promise.all(more.map((url) => open(deps, url, resolve).catch(() => null)));
  return [front, ...rest.filter((p) => p !== null)];
}

/** The same through the hidden browser window, for a site that answers only a browser. */
async function seen(sight: NonNullable<Platform['lookAtSite']>, host: string, resolve?: Resolve): Promise<Page[]> {
  const { href } = await assertPublicUrl(`https://${host}/`, resolve);
  const { computer, inner } = await sight(href, { inner: (first) => withinTime(() => tellingPages(first.html, first.url)) });
  if (computer.error) throw new Error(computer.error);
  if (computer.status >= 400) throw new Error(`HTTP ${computer.status}`);
  return [computer, ...inner.filter((p) => !p.error && p.status < 400)];
}

export async function readSite(deps: FeedDeps, host: string, how: { resolve?: Resolve; sight?: Platform['lookAtSite'] } = {}): Promise<SiteWords> {
  const pages = await plain(deps, host, how.resolve).catch((e: unknown) => {
    if (!how.sight) throw e;
    return seen(how.sight, host, how.resolve);
  });
  const front = pages[0]!;
  const all = pages.flatMap((p) => {
    try {
      return [withinTime(() => wordsOf(p.html, host))];
    } catch {
      return []; // a page that takes too long to read says nothing
    }
  });
  const join = (key: 'nip' | 'krs' | 'vat' | 'mails' | 'social' | 'tech', max: number) => uniq(all.flatMap((w) => w[key]), max);
  return { url: front.url, title: all[0]?.title ?? '', nip: join('nip', 3), krs: join('krs', 3), vat: join('vat', 3), mails: join('mails', 5), social: join('social', 6), tech: join('tech', 8) };
}
