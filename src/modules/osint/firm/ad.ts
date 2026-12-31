import { readCappedText } from '@main/web/body';
import { decodeEntities, stripTags } from '@main/web/html';
import { openPublic } from '@main/web/open';
import type { Resolve } from '@main/web/public-address';
import { UA } from '@main/web/search';
import { withinTime } from '@main/web/within-time';
import { hostOf } from '../dossier/recognise';
import { str, type FeedDeps } from '../feeds/common';
import { bearsFirm, ownAddress } from './clues';

/** What the page of a vacancy or an order says of who placed it. */
export interface Ad {
  title: string;
  /** the firm's name; '' = the board hides it, or it is a private person's */
  firm: string;
  /** the firm's own site, when the board gives it */
  site: string;
  /** the words of the ad itself, without the board's own around them: a board's footer has numbers of its own */
  text: string;
  /** the page describes a vacancy in the common form (schema.org), whatever site it stands on */
  posting: boolean;
}

type Json = Record<string, unknown>;
const PAGE_BYTES = 4_000_000;
const obj = (v: unknown): Json => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const FOR_SALE = /na sprzeda|for sale|kup (?:t[eę] )?domen|buy this domain|parked|domain ?name|aftermarket|hugedomains|afternic|sedo|premium\.pl/i;
const HIDDEN = /^(?:confidential|poufne|anonim|ukryt|pracodawca$|firma$)/i;

function parsed(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** The described things of a page (JSON-LD), those inside a list or a graph too. */
function described(html: string): Json[] {
  return [...html.matchAll(/<script[^>]{0,200}application\/ld\+json[^>]{0,200}>([\s\S]*?)<\/script>/gi)].flatMap((m) => {
    const v = parsed(m[1]!);
    const list = Array.isArray(v) ? v : Array.isArray(obj(v)['@graph']) ? (obj(v)['@graph'] as unknown[]) : [v];
    return list.map(obj);
  });
}

/** The quoted string that begins at `from`, its own quotes escaped inside. */
function quoted(text: string, from: number): string {
  for (let end = text.indexOf('"', from + 1); end > 0; end = text.indexOf('"', end + 1)) {
    let slashes = 0;
    while (text[end - 1 - slashes] === '\\') slashes += 1;
    if (slashes % 2 === 0) return text.slice(from, end + 1);
  }
  return '""';
}

/** OLX keeps the ad in a string of its page; a business is named there also when the described form says «confidential». */
function olx(html: string): Pick<Ad, 'firm' | 'text'> | null {
  const at = html.indexOf('window.__PRERENDERED_STATE__');
  const open = at < 0 ? -1 : html.indexOf('"', at);
  if (open < 0) return null;
  const state = obj(parsed(str(parsed(quoted(html, open)))));
  const ad = obj(obj(state['jobAd'])['job'] ?? obj(state['ad'])['ad']);
  const contact = str(obj(ad['contact'])['name']);
  const named = str(obj(ad['employer'])['companyName']) || str(obj(ad['user'])['company_name']);
  return { firm: named || (ad['isBusiness'] === true && bearsFirm(contact) ? contact : ''), text: stripTags(str(ad['description'])) };
}

/** The firm's site in the page's own data, where the described form does not give it (No Fluff Jobs, Just Join IT). */
const SITE_IN_DATA = [/\\?"companyUrl\\?"\s*:\s*\\?"(https?:[^"\s]{6,200}?)\\?"/, /"profiles"\s*:\s*\{\s*"url"\s*:\s*"(https?:[^"\s]{6,200})"/];

/** Reads one ad's page; pure, so the tests give it made-up pages. */
export function adOf(html: string): Ad {
  const things = described(html);
  const job = things.find((t) => t['@type'] === 'JobPosting');
  const offer = things.find((t) => t['@type'] === 'Product' || t['@type'] === 'Offer' || t['@type'] === 'Service');
  const by = job?.['hiringOrganization'];
  const name = decodeEntities(typeof by === 'string' ? by : str(obj(by)['name'])).trim();
  const own = olx(html);
  const inData = SITE_IN_DATA.map((re) => re.exec(html)?.[1]?.replace(/\\u002F/gi, '/').replaceAll('\\', '') ?? '');
  const site = [str(obj(by)['sameAs']), str(obj(by)['url']), ...inData].map((u) => hostOf(u) ?? '').find((h) => h !== '' && ownAddress(h)) ?? '';
  const meta = /<meta[^>]{0,200}(?:name|property)=["'](?:og:)?description["'][^>]{0,200}content=["']([^"']{0,3000})/i.exec(html)?.[1] ?? '';
  const words = str(job?.['description']) || str(offer?.['description']);
  return {
    title: stripTags(decodeEntities(str(job?.['title']) || str(offer?.['name']) || (/<title[^>]*>([\s\S]{0,400}?)<\/title>/i.exec(html)?.[1] ?? ''))).slice(0, 200),
    firm: (name && !HIDDEN.test(name) ? name : (own?.firm ?? '')).slice(0, 160),
    site,
    text: (own?.text || stripTags(decodeEntities(words || meta))).slice(0, 20_000),
    posting: job !== undefined,
  };
}

/** The title of a site's front page; null = nobody lives there: it does not open or its name is for sale. */
export async function frontTitle(deps: FeedDeps, host: string, resolve?: Resolve): Promise<string | null> {
  try {
    const { res, url } = await openPublic(deps.http, `https://${host}/`, { 'user-agent': UA, accept: 'text/html', 'accept-language': 'pl,en;q=0.8' }, resolve);
    const html = await readCappedText(res, 400_000);
    const title = stripTags(decodeEntities(/<title[^>]*>([\s\S]{0,400}?)<\/title>/i.exec(html)?.[1] ?? ''));
    return !title || FOR_SALE.test(`${title} ${hostOf(url) ?? ''}`) ? null : title.slice(0, 160);
  } catch {
    return null;
  }
}

/** Opens the page of an ad. A board that lets only a browser in is not got round: that is an error, «HTTP 403». */
export async function readAd(deps: FeedDeps, url: string, resolve?: Resolve): Promise<Ad> {
  const { res } = await openPublic(deps.http, url, { 'user-agent': UA, accept: 'text/html', 'accept-language': 'pl,en;q=0.8' }, resolve);
  const html = await readCappedText(res, PAGE_BYTES);
  return withinTime(() => adOf(html));
}
