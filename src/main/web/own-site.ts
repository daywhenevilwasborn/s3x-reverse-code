import type { Clock } from '@main/core/clock';
import type { HttpFetch } from '@main/core/context';
import { readCappedText } from './body';
import { decodeEntities } from './html';
import { engineResting, politeTurn, restEngine, UA } from './search';

const RESULTS_BYTES = 2_000_000;

/** directories, maps, socials and booking platforms: a search hit on these is never the business's own site */
const NOT_OWN_SITE =
  /(pkt\.pl|panoramafirm|zumi|aleo|gowork|znanylekarz|oferteo|fixly|olx|targeo|pyszne|wolt|glovo|trojmiasto|ceneo|booking\.com|gazeta\.pl|onet|wp\.pl|yelp|facebook|instagram|tripadvisor|mapquest|yellowpages|restaurantji|restaurantguru|chamberofcommerce|doordash|ubereats|grubhub|google|bing|yahoo|foursquare|linkedin|twitter|x\.com|tiktok|pinterest|youtube|opentable|wheree|placejoys|bbb\.org|manta|nextdoor|alignable|zomato|menupix|allmenus|seamless|postmates|toasttab|squareup|square\.site|linktr\.ee|wikipedia|reddit|patch\.com|eater|thumbtack|weddingwire|theknot|zola|etsy|groupon|clutch|zoominfo|birdeye|cylex|hotfrog|brownbook|citysearch|superpages|whitepages|apple\.com|booksy|vagaro|fresha|mindbody|classpass|expatexchange|snoflo|yelp\.|sites\.google|foodeist|waze|uber\.com|tock|resy|slicelife|beyondmenu|clover|toasttab|ezcater|cakeresume|indeed|glassdoor|ziprecruiter)/i;
const NAME_STOPWORDS = new Set(['salon', 'gabinet', 'pracownia', 'kawiarnia', 'piekarnia', 'cukiernia', 'kwiaciarnia', 'fryzjer', 'barber', 'studio', 'zaklad', 'biuro', 'restauracja', 'the', 'and', 'cafe', 'coffee', 'bakery', 'shop', 'studio', 'gallery', 'florist', 'flowers', 'yoga', 'pilates', 'house', 'company', 'inc', 'llc', 'co']);
const CYR: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', ә: 'a', ғ: 'g', қ: 'k', ң: 'n', ө: 'o', ұ: 'u', ү: 'u', һ: 'h', і: 'i' };
/** Letters without accents ("Wrocław" = "wroclaw", «Золотой» = "zolotoy"), so a name can be compared with a domain. */
const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/gi, 'l')
    .replace(/[а-яёәғқңөұүһі]/gi, (ch) => CYR[ch.toLowerCase()] ?? ch);
const normName = (s: string): string => fold(s.toLowerCase()).replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

/** Does the web address look like the business's own domain (its name in the host)? */
function looksLikeOwnSite(url: string, name: string): boolean {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return false;
  }
  if (NOT_OWN_SITE.test(host)) return false;
  const label = normName(host.split('.').slice(0, -1).join(''));
  const full = normName(name);
  if (label.length < 4 || full.length < 3) return false;
  if (label.includes(full) || (full.includes(label) && label.length >= 6)) return true;
  const tokens = fold(name.toLowerCase()).split(/[^a-z0-9]+/).filter((t) => t.length >= 4 && !NAME_STOPWORDS.has(t));
  return tokens.length > 0 && tokens.every((t) => label.includes(t)) ;
}

/** Looks for the business's own website with a plain web search (public results page, one polite request). */
export async function searchSite(http: HttpFetch, clock: Clock, name: string, city: string, country = 'US'): Promise<string> {
  const q = new URLSearchParams(country === 'PL' ? { q: `${name} ${city}`, kl: 'pl-pl' } : country === 'GB' ? { q: `${name} ${city}`, kl: 'uk-en' } : country === 'CIS' ? { q: `${name} ${city}`, kl: 'ru-ru' } : { q: `${name} ${city}` }).toString();
  const lang = country === 'PL' ? 'pl-PL,pl;q=0.9,en;q=0.5' : country === 'GB' ? 'en-GB,en;q=0.9' : country === 'CIS' ? 'ru-RU,ru;q=0.9,en;q=0.5' : 'en-US,en;q=0.9';
  // the same polite pace as the agents' search: one request at a time with a pause, and a rest after a refusal
  if (engineResting('ddg')) throw new Error('search is resting after a refusal');
  await politeTurn('ddg', clock);
  const response = await http(`https://html.duckduckgo.com/html/?${q}`, { headers: { 'user-agent': UA, 'accept-language': lang }, signal: AbortSignal.timeout(8_000) });
  if (!response.ok || response.status === 202) {
    if ([202, 403, 429].includes(response.status)) restEngine('ddg');
    throw new Error(`search HTTP ${response.status}`);
  }
  const html = await readCappedText(response, RESULTS_BYTES);
  if (!html.includes('result__a')) {
    if (/anomaly|captcha/i.test(html)) restEngine('ddg');
    throw new Error('search gave no results page');
  }
  for (const m of html.matchAll(/class="result__a"[^>]*href="([^"]+)"/g)) {
    const raw = decodeEntities(m[1]!);
    let target = raw;
    try {
      const u = new URL(raw, 'https://duckduckgo.com');
      target = u.searchParams.get('uddg') ?? raw;
    } catch {
      continue;
    }
    if (/^https?:\/\//.test(target) && looksLikeOwnSite(target, name)) return target;
  }
  return '';
}
