import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import { instagramHandle, pickSocial } from '@shared/social';
import type { AppContext } from '@main/core/context';
import type { LeadCreate } from '../leads/contract';
import { cityBox, cityKey, countryOf, countryOfCity, findCity, languageOf, NICHES, nicheWord, STATES, type Country, type FinderNiche } from './catalog';
import { activityOf, signalsOf } from '@modules/leads/api';
import type { FinderJob, FinderStart } from './contract';
import { pageIsFirm, plainName } from './sunbiz';
import { lookalikeOrder, replierProfile, REPLIES_TO_WAKE } from './lookalike';
import { engineResting, politeTurn, restEngine } from '@modules/agents/api';
import { contactPages, mailsOnPage, mailTier, ownMail as ownSiteMail, rankMails, spareLine } from '@shared/site-mail';

type Deps = Pick<AppContext, 'db' | 'clock' | 'http' | 'log' | 'events'>;

const OVERPASS_SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const UA_BOT = 'S3X-REVERSE research (public data; contact on request)';
const UA_BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36';
const PAGE_LIMIT = 600_000;
/** most homepages checked per (city, niche) */
const SITE_CAP = 30;
const PARALLEL = 6;
const PAUSE_MS = 2_000;
/** most web-search look-ups per (city, niche) and the pause after each */
const SEARCH_CAP = 25;
const SEARCH_PAUSE_MS = 2_500;
const SEARCH_OFF_MS = 30 * 60_000;
/** below this many strong US e-mail leads in the queue, the finder searches on its own (a warm mailbox sends 25 a day = 2 days) */
export const AUTO_FLOOR = 60;
/** trades searched in one automatic pass (every 20 min): three brought about one strong lead */
const AUTO_CELLS = 6;
/** where a missing online booking or ordering is the reason to write, best first */
/** big local markets first (the catalog is ordered like the tile map, Alaska first) */
const AUTO_STATES = ['TX', 'CA', 'FL', 'NY', 'IL', 'GA', 'AZ', 'CO', 'WA', 'NC', 'TN', 'OR', 'MN', 'MA', 'PA', 'OH', 'MI', 'NV', 'UT', 'MO', 'VA', 'NJ', 'MD', 'WI'];
/**
 * brands and shops that sell through their site and businesses that live on bookings from it come
 * first; cafés and bakeries (670 of the base, 0 replies) are no longer searched by themselves.
 */
export const AUTO_NICHES = ['boutique', 'jewelry', 'cosmetics', 'furniture', 'gift', 'bicycle', 'guesthouse', 'fitness', 'dentist', 'chiro', 'physio', 'beauty', 'salon', 'tattoo', 'yoga', 'martial', 'dance', 'grooming', 'florist', 'wine', 'chocolate', 'roaster', 'petshop', 'optician', 'escape', 'music'];
const NO_SITE = 'нет сайта в данных карты, по домену почты и в поиске (проверить вручную)';
const NO_SITE_MAIL = 'нет сайта в данных карты и по домену почты (проверить вручную)';

const CHAINS =
  /\b(starbucks|dunkin|supercuts|great clips|sport clips|aspen dental|pearle|jiffy|midas|monro|firestone|petco|petsmart|panera|tim hortons|peet|caribou|jersey mike|subway|mcdonald|chick-fil|crumbl|nothing bundt|club pilates|orangetheory|planet fitness|anytime|lifetime|ymca|pure barre|yoga ?works|y7|corepower|f45|barry|solidcore|massage envy|european wax|drybar|regis|fantastic sams|smile direct|western union|coldwell|re\/max|remax|keller williams|century 21|compass|redfin|exp realty|berkshire hathaway|howard hanna|allstate|state farm|farmers insurance|yoga ?six|barre3|phenix salon|sola salon|salons by js|my salon suite|stretchlab|cyclebar|rumble boxing|hand & stone|elements massage|the joint chiropractic|heartland dental|western dental|great harvest|einstein bros|bruegger|insomnia cookies|edible arrangements|kumon|waxing the city|hello sugar|amazing lash|tutu school|the little gym|my gym|gymboree|school of rock|mathnasium|code ninjas|goldfish swim|arthur murray|fred astaire|painting with a twist|pinot['’]?s palette|board & brush|(?:the )?escape game|escape the room|beat the bomb|crunch fitness|gold['’]?s gym|la fitness|equinox|soulcycle|title boxing|9round|lash lounge|deka lash|lip lab|scissors & scotch|warby parker|lenscrafters|visionworks|america['’]?s best|for eyes|mattress firm|ashley (?:home)?store|ethan allen|west elm|pottery barn|sephora|ulta|bluemercury|kendra scott|pandora|zales|kay jewelers|jared|lululemon|athleta|anthropologie|madewell|j\.? ?crew|loewe|gucci|prada|celebrate dental|ideal dental|pet supplies plus|woof gang|scenthound|the whole dog market)\b/i;

/** Polish chains and big networks: not a pitch for a small studio */
const CHAINS_PL =
  /(?<![\wÀ-ɏ])(żabka|zabka|biedronka|rossmann|hebe|costa coffee|green caffè nero|green caffe nero|starbucks|pizza hut|kfc|burger king|mcdonald|tchibo|empik|lux ?med|medicover|enel-?med|diagnostyka|dentim|neodentica|vulco|euromaster|feu vert|norauto|bosch car service|oponeo|metrohouse|freedom nieruchomości|home ?broker|re\/max|remax|century 21|cukiernia sowa|wedel|smyk|inglot|douglas|sephora)(?![\wÀ-ɏ])/i;

const BUILDERS: [string, RegExp][] = [
  ['webwave', /webwave/i],
  ['jimdo', /jimdo/i],
  ['zyro', /zyro|hostinger website/i],
  ['wix', /wixstatic|wix\.com|X-Wix/i],
  ['squarespace', /squarespace/i],
  ['weebly', /weebly/i],
  ['godaddy', /godaddy|wsimg\.com|secureserver/i],
  ['webflow', /webflow/i],
  ['shopify', /cdn\.shopify|shopify/i],
  ['wordpress', /wp-content|wp-includes/i],
  ['duda', /dudaone|multiscreensite/i],
  ['carrd', /carrd\.co/i],
];
const BOOKING =
  /versum|noona|znanylekarz|docplanner|bookero|reservio|planfi|ubook|booksy|squareup\.com|square\.site|getporter|vagaro|acuity|calendly|fresha|mindbody|glossgenius|opentable|resy\.com|toasttab|tock|zenoti|schedulicity|simplybook|setmore|appointy|jane\.app|zocdoc|mangomint|boulevard|clover\.com|order\.online|yclients|dikidi|easyweek|sonline|bukza|arnica\.pro|ycl\.ink/i;
const JUNK_MAIL = /(mystore|company\.com|yourdomain|domain\.com|youremail|sentry|wixpress|example|domain|email@|your@|name@|user@|@2x|\.png|\.jpg|\.webp|\.svg|godaddy|squarespace|wix\.com|schema\.org|cloudflare|booksy\.com|fonts?\b|latofonts|pixelspread)/i;
const FREE_MAIL = ['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com', 'me.com', 'comcast.net', 'live.com', 'msn.com', 'att.net', 'sbcglobal.net', 'verizon.net'];
/** pages that mean "there is no real site here": parked, expired, hosting placeholder, builder error */
const DEAD_PAGE =
  /website expired|account has expired|connectyourdomain|lander_system|["'/]lander["']|domain (?:is )?for sale|buy this domain|this domain (?:may be|is) (?:for sale|parked)|defaultwebpage\.cgi|default web site page|account suspended|domain has expired|site not found/i;
/** the place itself invites offers and collaboration: a message to them is an answer to an invitation (Poland, art. 398 PKE: consent first) */
export const INVITES =
  /zapraszamy do wsp[oó]łpracy|zapraszam do wsp[oó]łpracy|(?:jeste[śs]my|jestem) otwarci? na wsp[oó]łprac|otwarci? na wsp[oó]łprac|oferty wsp[oó]łpracy|propozycje wsp[oó]łpracy|zapytania ofertowe|przyjmuj(?:emy|ę) oferty|nawi[aą]żemy wsp[oó]łprac|szukamy wsp[oó]łpracy|open to (?:collaborat|partnership|proposals|new projects)|we welcome (?:partnership|collaborat|proposals)|business inquiries|looking for (?:partners|vendors)|vendor inquir|submit (?:a )?proposal/i;

/** hand-made pages from the 90s */
const LEGACY_GENERATOR = /<meta[^>]+name=["']generator["'][^>]+content=["'][^"']*(homestead|frontpage|netscape|dreamweaver|iweb)/i;

/** The address of a business site guessed from an own-domain e-mail (map data often has the e-mail but not the website). */
const PLACEHOLDER_HOST = /^(example|yourdomain|domain|email|test)\.|godaddy|squarespace|wix(press)?\.com|cloudflare|sentry/i;

function siteFromMail(email: string): string {
  const dom = (email.split('@')[1] ?? '').toLowerCase().replace(/^www\./, '');
  if (!dom || FREE_MAIL.includes(dom) || PLACEHOLDER_HOST.test(dom) || !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(dom)) return '';
  return `https://www.${dom}`;
}


/** directories, maps, socials and booking platforms: a search hit on these is never the business's own site */
const NOT_OWN_SITE =
  /(pkt\.pl|panoramafirm|zumi|aleo|gowork|znanylekarz|oferteo|fixly|olx|targeo|pyszne|wolt|glovo|trojmiasto|ceneo|booking\.com|gazeta\.pl|onet|wp\.pl|yelp|facebook|instagram|tripadvisor|mapquest|yellowpages|restaurantji|restaurantguru|chamberofcommerce|doordash|ubereats|grubhub|google|bing|yahoo|foursquare|linkedin|twitter|x\.com|tiktok|pinterest|youtube|opentable|wheree|placejoys|bbb\.org|manta|nextdoor|alignable|zomato|menupix|allmenus|seamless|postmates|toasttab|squareup|square\.site|linktr\.ee|wikipedia|reddit|patch\.com|eater|thumbtack|weddingwire|theknot|zola|etsy|groupon|clutch|zoominfo|birdeye|cylex|hotfrog|brownbook|citysearch|superpages|whitepages|apple\.com|booksy|vagaro|fresha|mindbody|classpass|expatexchange|snoflo|yelp\.|sites\.google|foodeist|waze|uber\.com|tock|resy|slicelife|beyondmenu|clover|toasttab|ezcater|cakeresume|indeed|glassdoor|ziprecruiter)/i;
const NAME_STOPWORDS = new Set(['salon', 'gabinet', 'pracownia', 'kawiarnia', 'piekarnia', 'cukiernia', 'kwiaciarnia', 'fryzjer', 'barber', 'studio', 'zaklad', 'biuro', 'restauracja', 'the', 'and', 'cafe', 'coffee', 'bakery', 'shop', 'studio', 'gallery', 'florist', 'flowers', 'yoga', 'pilates', 'house', 'company', 'inc', 'llc', 'co']);
/** Letters without accents ("Wrocław" = "wroclaw"), so a Polish name can be compared with a domain. */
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
export async function searchSite(http: Deps['http'], clock: Deps['clock'], name: string, city: string, country: Country = 'US'): Promise<string> {
  const q = new URLSearchParams(country === 'PL' ? { q: `${name} ${city}`, kl: 'pl-pl' } : country === 'GB' ? { q: `${name} ${city}`, kl: 'uk-en' } : country === 'CIS' ? { q: `${name} ${city}`, kl: 'ru-ru' } : { q: `${name} ${city}` }).toString();
  const lang = country === 'PL' ? 'pl-PL,pl;q=0.9,en;q=0.5' : country === 'GB' ? 'en-GB,en;q=0.9' : country === 'CIS' ? 'ru-RU,ru;q=0.9,en;q=0.5' : 'en-US,en;q=0.9';
  // the same polite pace as the agents' search (web-research.ts): one request at a time with a pause, and a rest after a refusal
  if (engineResting('ddg')) throw new Error('search is resting after a refusal');
  await politeTurn('ddg', clock);
  const response = await http(`https://html.duckduckgo.com/html/?${q}`, { headers: { 'user-agent': UA_BROWSER, 'accept-language': lang }, signal: AbortSignal.timeout(8_000) });
  if (!response.ok || response.status === 202) {
    if ([202, 403, 429].includes(response.status)) restEngine('ddg');
    throw new Error(`search HTTP ${response.status}`);
  }
  const html = await response.text();
  if (!html.includes('result__a')) {
    if (/anomaly|captcha/i.test(html)) restEngine('ddg');
    throw new Error('search gave no results page');
  }
  for (const m of html.matchAll(/class="result__a"[^>]*href="([^"]+)"/g)) {
    const raw = decode(m[1]!);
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

function isCertError(error: unknown): boolean {
  const e = error as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const text = `${e?.code ?? ''} ${e?.cause?.code ?? ''} ${e?.message ?? ''} ${e?.cause?.message ?? ''}`;
  return /CERT|UNABLE_TO_VERIFY|SELF_SIGNED|certificate/i.test(text);
}

export interface Place {
  name: string;
  website: string;
  phone: string;
  email: string;
  instagram: string;
  /** Facebook page name from the business's own site (facebook.com/<this>) */
  facebook?: string;
  /** Telegram username (t.me/<this>) and WhatsApp number: how the Russian-speaking countries are reached */
  telegram?: string;
  whatsapp?: string;
  /** the site speaks Russian (null = no site to read) */
  russian?: boolean | null;
  /** how much the business uses its site, read from the page (activityOf without the traffic) */
  activity?: number;
  activityWhy?: string[];
  /** social links on the site that do not look like this business: kept in the notes to check, never a contact */
  unsure?: string[];
  /** the site's other addresses, best first: tried when the chosen one turns out dead */
  spares?: string[];
  address: string;
  /** the website was not in the map data: it is a guess from the e-mail domain */
  guessed?: boolean;
  /** a web search was made and found no own site */
  searched?: boolean;
}

interface Signals {
  https: boolean;
  viewport: boolean;
  builder: string;
  copyrightYear: number | null;
  booking: boolean;
  emails: string[];
  instagram: string;
  facebook: string;
  unsure: string[];
  bytes: number;
  /** the page is a parked / expired / placeholder page, not a real site */
  dead: boolean;
  /** the secure address fails its certificate check */
  certBroken: boolean;
  /** neither the secure nor the plain address could be read */
  unreadable: boolean;
  legacy: boolean;
  /** the page invites offers / collaboration */
  invites: boolean;
  telegram: string;
  whatsapp: string;
  /** the page (or a language version it links) is in Russian */
  russian: boolean;
  activity: number;
  activityWhy: string[];
}

export interface Scored extends Place {
  score: number;
  why: string[];
}

const tag = (tags: Record<string, string>, ...keys: string[]): string => {
  for (const k of keys) {
    const v = tags[k];
    if (v) return v.trim();
  }
  return '';
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The lead a scored place makes (the finder's notes: score, why, activity, spare mails). `tag` names who found it. */
export function leadFromPlace(p: Scored, url: string, city: string, niche: FinderNiche, country: Country, today: string, tag = 'finder'): LeadCreate {
  return {
    name: p.name.slice(0, 200),
    // a lead reached only by Telegram or WhatsApp is «other»: written to by hand
    channel: p.email ? 'email' : p.instagram ? 'instagram' : 'other',
    url,
    contact: [p.email, p.instagram ? `instagram.com/${p.instagram}` : '', p.telegram ? `t.me/${p.telegram}` : '', p.whatsapp ? `wa.me/${p.whatsapp}` : '', p.facebook ? `facebook.com/${p.facebook}` : '', p.phone].filter(Boolean).join('  '),
    niche: nicheWord(niche, country),
    city,
    language: languageOf(country),
    status: 'new',
    notes: `[${tag} ${today}] score ${p.score}: ${p.why.join('; ') || '—'}${p.activity ? `\nактивность (по странице) ${p.activity}: ${(p.activityWhy ?? []).join('; ')}` : ''}${country === 'CIS' ? `\nязык сайта: ${p.russian ? 'есть русский' : 'сайта нет, проверить вручную'}` : ''}${p.address ? `\n${p.address}` : ''}${p.unsure?.length ? `\nсоцсети на сайте не похожи на этот бизнес (проверить, в контакты не взяты): ${p.unsure.join('  ')}` : ''}${p.website ? `\n${spareLine(p.spares ?? []) || 'адреса на сайте: —'}` : ''}`,
  };
}


const decode = (s: string): string =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x?([0-9a-f]+);/gi, (m, n: string) => {
    const code = m.startsWith('&#x') ? parseInt(n, 16) : parseInt(n, 10);
    return Number.isFinite(code) ? String.fromCharCode(code) : m;
  });

/**
 * Which address the letter goes to. The site's own best address wins: the map's tag is often years old or another
 * business of the owner (Maple Street Coffee → contact@oldmilltavern.com bounced). The map's address is kept when the site
 * shows it too or shows none; the rest of the site's addresses stay as spares.
 */
export function chooseMail(mapMail: string, siteMails: readonly string[], site: string): { email: string; spares: string[] } {
  const map = mapMail.trim().toLowerCase();
  if (siteMails.length === 0) return { email: map, spares: [] };
  if (map && siteMails.includes(map) && mailTier(map) <= mailTier(siteMails[0]!)) return { email: map, spares: siteMails.filter((m) => m !== map) };
  const spares = siteMails.slice(1);
  if (map && !siteMails.includes(map) && ownSiteMail(map, site)) spares.push(map);
  return { email: siteMails[0]!, spares };
}

async function readPage(http: Deps['http'], url: string): Promise<{ html: string; final: string }> {
  const response = await http(url, { headers: { 'user-agent': UA_BROWSER, 'accept-language': 'en-US,en;q=0.9' }, signal: AbortSignal.timeout(12_000) });
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader && size < PAGE_LIMIT) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    size += value.length;
  }
  void reader?.cancel().catch(() => undefined);
  return { html: Buffer.concat(chunks).toString('utf8'), final: response.url || url };
}

/** t.me paths that are not an account */
const TG_SERVICE = /^(share|joinchat|iv|addstickers|addemoji|proxy|socks|s|c|setlanguage|login|confirmphone)$/i;

/** The business's Telegram username from a page or a map tag («t.me/name», «@name», a full link), or ''. */
export function telegramOf(text: string): string {
  const m = /(?<![\w.-])(?:(?:https?:)?\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/([A-Za-z0-9_]{5,32})(?![A-Za-z0-9_/])/i.exec(text) ?? /^\s*@?([A-Za-z][A-Za-z0-9_]{4,31})\s*$/.exec(text);
  return m && !TG_SERVICE.test(m[1]!) ? m[1]! : '';
}

/** The WhatsApp number from a page or a map tag (wa.me, api.whatsapp.com, a plain number in the tag), digits only, or ''. */
export function whatsappOf(text: string, tag = false): string {
  const m = /(?:wa\.me\/|api\.whatsapp\.com\/send\/?\?phone=|whatsapp:\/\/send\/?\?phone=)\+?(\d{8,15})/i.exec(text);
  if (m) return m[1]!;
  if (!tag) return '';
  const digits = text.replace(/[^\d]/g, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : '';
}

const RU_WORDS = /(?<![а-яё])(?:для|услуги|контакты|цены|запись|записаться|доставка|заказать|телефон|адрес|работаем|наши|каталог|корзина|главная|о нас)(?![а-яё])/gi;

/** The page is Russian, or links a Russian version of itself (a Georgian or Armenian site with «/ru/»). */
export function speaksRussian(html: string, text: string): boolean {
  if (/<html[^>]+lang=["']?ru/i.test(html) || /hreflang=["']ru/i.test(html) || /href=["'](?:https?:\/\/[^"']+)?\/ru(?:\/|["'])/i.test(html)) return true;
  return (text.match(RU_WORDS) ?? []).length >= 3;
}

/** Reads a public homepage (first ~600 KB) and notes what a web designer would care about. */
async function analyze(http: Deps['http'], url: string, name = ''): Promise<Signals> {
  let certBroken = false;
  let page: { html: string; final: string } | null;
  try {
    page = await readPage(http, url);
  } catch (error) {
    // a broken certificate is a finding, not a reason to drop the place: read the plain address instead
    if (!isCertError(error) || !url.startsWith('https://')) throw error;
    certBroken = true;
    page = await readPage(http, url.replace(/^https:/, 'http:')).catch(() => null);
  }
  if (!page) {
    return { https: false, viewport: true, builder: 'custom/unknown', copyrightYear: null, booking: false, emails: [], instagram: '', facebook: '', unsure: [], bytes: 0, dead: false, certBroken: true, unreadable: true, legacy: false, invites: false, telegram: '', whatsapp: '', russian: false, activity: 0, activityWhy: [] };
  }
  const { html, final } = page;
  // the plain address redirected to a working secure one: the problem is only the other spelling, not worth a pitch
  if (certBroken && final.startsWith('https://')) certBroken = false;
  const builder = BUILDERS.find(([, re]) => re.test(html))?.[0] ?? 'custom/unknown';
  const years = [...html.matchAll(/(?:©|&copy;|copyright)[^0-9<]{0,30}((?:19|20)\d{2})/gi)].map((m) => Number(m[1]));
  // what a visitor can read: styles, scripts and comments go first. Site builders inline web fonts whose licence
  // comment names the font authors with their e-mails (type.designer@…, team@fontfoundry.com): those are never the business
  const visible = html
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    // structured data (ld+json) stays: it often holds the business's real address
    .replace(/<script\b(?![^>]*ld\+json)[\s\S]*?<\/script>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
  const text = decode(visible.replace(/<[^>]+>/g, ' '));
  // escape-safe («\ninfo@» was read as «ninfo@»), and the contact page too when the home page shows no address a
  // person reads (Harborlight: home had only webmaster@, the contact page info@ and sales@)
  let found = mailsOnPage(html).filter((m) => !JUNK_MAIL.test(m) && ownSiteMail(m, final));
  if (!found.some((m) => mailTier(m) === 0)) {
    for (const u of contactPages(html, final)) {
      const more = await readPage(http, u).catch(() => null);
      if (more) found = [...found, ...mailsOnPage(more.html).filter((m) => !JUNK_MAIL.test(m) && ownSiteMail(m, final))];
      if (found.some((m) => mailTier(m) === 0)) break;
    }
  }
  const emails = rankMails(found, final);
  // the account that looks like this business, not the first link on the page (builder, designer, widget): see social.ts
  const who = { name, domain: final };
  const ig = pickSocial(html, 'instagram', who);
  const fb = pickSocial(html, 'facebook', who);
  const viewport = /<meta[^>]+name=["']?viewport/i.test(html);
  const used = activityOf(signalsOf(html, null));
  return {
    https: final.startsWith('https://'),
    viewport,
    builder,
    copyrightYear: years.length ? Math.max(...years) : null,
    booking: BOOKING.test(html),
    emails: emails.slice(0, 4),
    instagram: ig.handle,
    facebook: fb.handle,
    unsure: [...ig.unsure.map((h) => `instagram.com/${h}`), ...fb.unsure.map((h) => `facebook.com/${h}`)],
    bytes: html.length,
    // parked, expired and placeholder pages are small; a big page that merely mentions "domain for sale" (a widget, an artwork) is a real site
    dead: html.length < 60_000 && DEAD_PAGE.test(html),
    certBroken,
    unreadable: false,
    legacy: LEGACY_GENERATOR.test(html) || (!viewport && /<font[\s>]|<center>/i.test(html)),
    invites: INVITES.test(text),
    telegram: telegramOf(html),
    whatsapp: whatsappOf(html),
    russian: speaksRussian(html, text),
    activity: used.score,
    activityWhy: used.why,
  };
}

/** How much a place needs a better site: the reasons are written for the lead's note. */
function pitchScore(sig: Signals, niche: FinderNiche): { score: number; why: string[] } {
  let score = 0;
  const why: string[] = [];
  if (sig.unreadable) return { score: 4, why: ['сайт не открывается (ошибка сертификата), проверить вручную'] };
  // they ask for offers themselves: first in the queue, whatever the state of the site
  if (sig.invites) {
    score += 10;
    why.push('САМИ ПРИГЛАШАЮТ предложения/сотрудничество (на сайте): писать первым');
  }
  if (sig.dead) {
    score += 6;
    why.push('сайт-заглушка: домен припаркован, просрочен или пустая страница хостинга');
  }
  if (sig.certBroken) {
    score += 3;
    why.push('сертификат HTTPS не работает');
  }
  if (!sig.viewport) {
    score += 3;
    why.push('нет мобильной версии');
  }
  if (!sig.https && !sig.certBroken) {
    score += 2;
    why.push('нет HTTPS');
  }
  if (sig.legacy) {
    score += 2;
    why.push('вёрстка 90-х (старый конструктор или таблицы)');
  }
  if (sig.copyrightYear && sig.copyrightYear <= 2022) {
    score += 2;
    why.push(`© ${sig.copyrightYear}`);
  }
  if (['wix', 'weebly', 'godaddy', 'duda'].includes(sig.builder)) {
    score += 2;
    why.push(`шаблонный конструктор (${sig.builder})`);
  } else if (sig.builder === 'squarespace') {
    score += 1;
    why.push('Squarespace-шаблон');
  }
  if (!sig.booking && niche.booking) {
    score += 1;
    why.push('нет онлайн-записи');
  }
  if (sig.bytes < 6000) {
    score += 1;
    why.push('почти пустая страница');
  }
  return { score, why };
}

async function inPool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await work(items[i]!);
      }
    }),
  );
  return out;
}

interface JobState extends FinderJob {
  request: FinderStart;
  cancelled: boolean;
  failedCells: number;
}

export class FinderService {
  private jobs: JobState[] = [];
  private seq = 0;
  private working = false;
  private searchFails = 0;
  private searchOffUntil = 0;

  constructor(
    private readonly deps: Deps,
    private readonly addLead: (input: LeadCreate) => void,
    /** the shared settings, for the mechanics' switches (absent in bare tests: off) */
    private readonly settingsOf?: () => ReturnType<AppContext['settings']['get']>,
  ) {}

  list(): FinderJob[] {
    return this.jobs.map(({ request: _request, cancelled: _cancelled, failedCells: _failed, ...job }) => job).reverse();
  }

  start(request: FinderStart): FinderJob {
    const cities = request.cities.filter((key) => findCity(key));
    const niches = request.niches.filter((id) => NICHES.some((n) => n.id === id));
    if (cities.length === 0 || niches.length === 0) throw new DeskError('VALIDATION', 'finder.nothingToSearch');
    const where = cities.length === 1 ? cities[0]! : `${cities.length} гор.`;
    const what = niches.length === 1 ? NICHES.find((n) => n.id === niches[0])!.ru : `${niches.length} ниш`;
    const job: JobState = {
      id: ++this.seq,
      label: `${where} · ${what}`,
      status: 'queued',
      cellsDone: 0,
      cellsTotal: cities.length * niches.length,
      current: '',
      found: 0,
      added: 0,
      error: null,
      startedAt: nowIso(this.deps.clock),
      finishedAt: null,
      request: { ...request, cities, niches },
      cancelled: false,
      failedCells: 0,
    };
    this.jobs.push(job);
    this.changed();
    void this.pump();
    return this.list().find((j) => j.id === job.id)!;
  }

  /**
   * Keeps the US letter queue fed: when fewer than AUTO_FLOOR strong e-mail leads wait, searches the next city for niches
   * where people book or order online (the letters' best reason), each (city, niche) once. Nothing is sent; the new leads
   * go through the usual site check before any letter. Returns the started job, or null when nothing was needed.
   */
  private lookalikeOn(): boolean {
    return this.settingsOf?.().reverse.mechanics.lookalike ?? false;
  }

  autoFill(): FinderJob | null {
    if (this.jobs.some((j) => j.status === 'queued' || j.status === 'running')) return null;
    // only leads that can still get a first letter: a lead whose letter went out, waits in the outbox or was taken off at
    // review stays «queued» but feeds nobody (44 such «waiting» leads kept the finder asleep, the writer starved)
    const outbox = !!this.deps.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_outbox'").get();
    const waiting = (this.deps.db
      .prepare(
        `SELECT city FROM leads l WHERE status = 'queued' AND channel = 'email' AND language = 'en' AND do_not_contact = 0 AND screen_state = 'strong'
           AND email_state NOT IN ('bad', 'blocked')
           ${outbox ? "AND NOT EXISTS (SELECT 1 FROM agent_outbox o WHERE o.lead_id = l.id AND (o.status IN ('sent', 'ready', 'held') OR (o.status = 'skipped' AND o.issues NOT LIKE '%[учебный]%')))" : ''}`,
      )
      .all() as { city: string }[]).filter((r) => countryOfCity(r.city) !== 'GB').length;
    if (waiting >= AUTO_FLOOR) return null;
    const done = new Set((this.deps.db.prepare("SELECT cell FROM finder_auto WHERE at NOT LIKE 'retry %'").all() as { cell: string }[]).map((r) => r.cell));
    const known = this.deps.db.prepare('SELECT COUNT(*) AS n FROM leads WHERE city = ? AND (niche = ? OR niche = ?)');
    const rank = (code: string) => { const i = AUTO_STATES.indexOf(code); return i < 0 ? AUTO_STATES.length : i; };
    // the states and niches of those who answered first, once there are enough answers (lookalike.ts)
    const profile = this.lookalikeOn() ? replierProfile(this.deps.db) : null;
    const awake = (profile?.n ?? 0) >= REPLIES_TO_WAKE;
    const usual = STATES.filter((st) => countryOf(st) === 'US').sort((a, b) => rank(a.code) - rank(b.code));
    const states = lookalikeOrder(usual, (st) => st.code, profile?.states ?? new Map(), awake);
    const autoNiches = lookalikeOrder(AUTO_NICHES, (id) => id, profile?.niches ?? new Map(), awake);
    for (const state of states) {
      for (const city of state.cities) {
        const key = cityKey(city, state);
        const niches = autoNiches.filter((id) => {
          const n = NICHES.find((x) => x.id === id)!;
          return !done.has(`${key}|${id}`) && (known.get(key, n.id, n.lead) as { n: number }).n === 0;
        }).slice(0, AUTO_CELLS);
        if (niches.length === 0) continue;
        const at = nowIso(this.deps.clock);
        const mark = this.deps.db.prepare("INSERT INTO finder_auto (cell, at) VALUES (?, ?) ON CONFLICT(cell) DO UPDATE SET at = 'again ' || excluded.at");
        for (const id of niches) mark.run(`${key}|${id}`, at);
        this.deps.log.info(`finder: ${waiting} strong US leads wait, searching ${key} for ${niches.join(', ')}`);
        return this.start({ cities: [key], niches, perCell: 10 });
      }
    }
    return null;
  }

  cancel(id: number): void {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || job.status === 'done' || job.status === 'cancelled' || job.status === 'error') return;
    job.cancelled = true;
    if (job.status === 'queued') this.finish(job, 'cancelled');
  }

  clear(): void {
    this.jobs = this.jobs.filter((j) => j.status === 'queued' || j.status === 'running');
    this.changed();
  }

  /** Leads per state, by the ", TX" suffix of the lead's city. */
  coverage(): Record<string, number> {
    const rows = this.deps.db.prepare(`SELECT city FROM leads WHERE city LIKE '%, %'`).all() as { city: string }[];
    const out: Record<string, number> = {};
    for (const { city } of rows) {
      const code = /,\s*([A-Z]{2,3})\s*$/.exec(city)?.[1] ?? ''; // UK regions have three letters
      if (STATES.some((s) => s.code === code)) out[code] = (out[code] ?? 0) + 1;
    }
    return out;
  }

  private changed(): void {
    this.deps.events.emit({ type: 'data:changed', namespace: 'finder' });
  }

  private finish(job: JobState, status: 'done' | 'cancelled' | 'error', error: string | null = null): void {
    job.status = status;
    job.error = error;
    job.current = '';
    job.finishedAt = nowIso(this.deps.clock);
    this.changed();
  }

  /** Jobs run one after another, so the free map service is not hammered. */
  private async pump(): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      for (let job = this.jobs.find((j) => j.status === 'queued'); job; job = this.jobs.find((j) => j.status === 'queued')) {
        await this.run(job);
      }
    } finally {
      this.working = false;
    }
  }

  private async run(job: JobState): Promise<void> {
    job.status = 'running';
    this.changed();
    const failed: [string, FinderNiche][] = [];
    try {
      for (const nicheId of job.request.niches) {
        const niche = NICHES.find((n) => n.id === nicheId)!;
        for (const key of job.request.cities) {
          if (job.cancelled) return this.finish(job, 'cancelled');
          job.current = `${key} · ${niche.ru}`;
          this.changed();
          try {
            const top = await this.cell(key, niche, job.request.perCell);
            job.found += top.length;
            job.added += this.save(top, key, niche);
          } catch (error) {
            // one cell failing (network, busy map server) must not end the whole task: it goes to a second pass at the end
            this.deps.log.warn(`lead finder: ${key} / ${niche.id} failed`, error);
            job.failedCells += 1;
            failed.push([key, niche]);
            job.error = `${error instanceof Error ? error.message : String(error)} (сервер карт занят: ячеек пока пропущено ${job.failedCells}, в конце повторю, задача идёт дальше)`;
          }
          job.cellsDone += 1;
          this.changed();
          this.deps.events.emit({ type: 'data:changed', namespace: 'leads' });
          if (job.cellsDone < job.cellsTotal) await sleep(PAUSE_MS);
        }
      }
      // second pass: the cells the busy map server refused the first time
      for (const [key, niche] of failed.splice(0)) {
        if (job.cancelled) return this.finish(job, 'cancelled');
        job.current = `повтор: ${key} · ${niche.ru}`;
        this.changed();
        await sleep(PAUSE_MS * 2);
        try {
          const top = await this.cell(key, niche, job.request.perCell);
          job.found += top.length;
          job.added += this.save(top, key, niche);
          job.failedCells -= 1;
        } catch {
          // still busy: stays counted as failed. The automatic search comes back to it once; its mark «done» was put
          // when the search began, so a city's whole trade was lost to one busy minute of the map server
          this.deps.db.prepare("UPDATE finder_auto SET at = 'retry ' || at WHERE cell = ? AND at NOT LIKE 'again %'").run(`${key}|${niche.id}`);
        }
        this.changed();
      }
      if (job.failedCells >= job.cellsTotal) return this.finish(job, 'error', job.error);
      this.finish(job, job.cancelled ? 'cancelled' : 'done', job.failedCells ? `ячеек не удалось: ${job.failedCells}` : null);
    } catch (error) {
      this.deps.log.warn('lead finder failed', error);
      this.finish(job, 'error', error instanceof Error ? error.message : String(error));
    }
  }

  private async overpass(key: string, niche: FinderNiche): Promise<Record<string, unknown>[]> {
    const [s, w, n, e] = cityBox(findCity(key)!.city);
    const body = niche.osm.map((f) => `node${f}(${s},${w},${n},${e});way${f}(${s},${w},${n},${e});`).join('');
    const query = `[out:json][timeout:90];(${body});out center tags 400;`;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await this.deps.http(OVERPASS_SERVERS[(attempt - 1) % OVERPASS_SERVERS.length]!, {
          method: 'POST',
          headers: { 'user-agent': UA_BOT, 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: query }).toString(),
          signal: AbortSignal.timeout(120_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return ((await response.json()) as { elements?: Record<string, unknown>[] }).elements ?? [];
      } catch (error) {
        if (attempt === 3) throw error;
        await sleep(8_000 * attempt);
      }
    }
    return [];
  }

  /**
   * A guessed site of a new company (new-firms.ts): kept only when the page names the company and Florida or its city,
   * then read like any place's homepage. Null: nothing there, a parked domain or someone else's site.
   */
  async firmSite(url: string, firm: { name: string; city: string }, niche: FinderNiche): Promise<Scored | null> {
    const page = await readPage(this.deps.http, url).catch(() => null);
    if (!page) return null;
    const text = page.html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
    if (!pageIsFirm(text, firm)) return null;
    const sig = await analyze(this.deps.http, url, firm.name).catch(() => null);
    if (!sig || sig.dead) return null;
    const { score, why } = pitchScore(sig, niche);
    const mail = chooseMail('', sig.emails, url);
    return {
      name: plainName(firm.name),
      website: url,
      phone: '',
      email: mail.email,
      spares: mail.spares,
      instagram: sig.instagram,
      facebook: sig.facebook,
      unsure: sig.unsure,
      telegram: sig.telegram,
      whatsapp: sig.whatsapp,
      russian: sig.unreadable ? null : sig.russian,
      activity: sig.activity,
      activityWhy: sig.activityWhy,
      address: '',
      score,
      why,
    };
  }

  /** The best places for one city and niche: public map data, then a polite look at each public homepage. */
  private async cell(key: string, niche: FinderNiche, perCell: number): Promise<Scored[]> {
    const country = countryOf(findCity(key)!.state);
    const elements = await this.overpass(key, niche);
    const places = new Map<string, Place>();
    for (const el of elements) {
      const t = (el['tags'] ?? {}) as Record<string, string>;
      const name = tag(t, 'name');
      if (!name || CHAINS.test(name) || (country === 'PL' && CHAINS_PL.test(name)) || t['brand'] || t['brand:wikidata']) continue;
      let website = tag(t, 'website', 'contact:website', 'url');
      if (website && !/^https?:\/\//.test(website)) website = `http://${website}`;
      const place: Place = {
        name,
        website,
        phone: tag(t, 'phone', 'contact:phone'),
        email: tag(t, 'email', 'contact:email'),
        // any spelling of the link; a platform's account or a broken link is no contact (see social.ts)
        instagram: instagramHandle(tag(t, 'contact:instagram', 'instagram')),
        telegram: telegramOf(tag(t, 'contact:telegram', 'telegram')),
        whatsapp: whatsappOf(tag(t, 'contact:whatsapp', 'whatsapp'), true),
        address: [tag(t, 'addr:housenumber'), tag(t, 'addr:street')].filter(Boolean).join(' '),
      };
      const have = places.get(name.toLowerCase());
      if (!have || (!have.website && place.website)) places.set(name.toLowerCase(), place);
    }
    const all = [...places.values()];
    // map data often lists an own-domain e-mail but no website: look at that domain before calling the place "without a site"
    for (const p of all) {
      const guess = !p.website && p.email ? siteFromMail(p.email) : '';
      if (guess) {
        p.website = guess;
        p.guessed = true;
      }
    }
    // places with no site and no own-domain mail: ask a web search (a few at a time, politely)
    const lookups = all.filter((p) => !p.website && (p.email || p.instagram || p.telegram || p.whatsapp)).slice(0, SEARCH_CAP);
    await inPool(lookups, 2, async (p) => {
      // after a few failures the search engine is blocking us: stop asking for a while instead of waiting on every place
      if (Date.now() < this.searchOffUntil) return;
      try {
        const found = await searchSite(this.deps.http, this.deps.clock, p.name, findCity(key)!.city.name, country);
        if (found) {
          p.website = found;
          p.guessed = true;
        }
        p.searched = true;
        this.searchFails = 0;
      } catch (error) {
        this.searchFails += 1;
        if (this.searchFails >= 3) {
          this.searchOffUntil = Date.now() + SEARCH_OFF_MS;
          this.deps.log.warn('lead finder: web search blocked, pausing look-ups', error);
        }
        // the place stays "no site, not verified"
      }
      await this.deps.clock.wait(SEARCH_PAUSE_MS);
    });
    const withSite = all.filter((p) => p.website).slice(0, SITE_CAP);
    const scored = await inPool(withSite, PARALLEL, async (p): Promise<Scored | null> => {
      const tries = p.guessed ? [p.website, p.website.replace('://www.', '://')] : [p.website];
      for (const url of tries) {
        try {
          const sig = await analyze(this.deps.http, url, p.name);
          const { score, why } = pitchScore(sig, niche);
          const mail = chooseMail(p.email, sig.emails, url);
          return { ...p, website: url, email: mail.email, spares: mail.spares, instagram: p.instagram || sig.instagram, facebook: sig.facebook, unsure: sig.unsure, telegram: p.telegram || sig.telegram, whatsapp: p.whatsapp || sig.whatsapp, russian: sig.unreadable ? null : sig.russian, activity: sig.activity, activityWhy: sig.activityWhy, score, why };
        } catch {
          // try the next spelling
        }
      }
      return p.guessed ? { ...p, website: '', score: 5, why: [p.searched ? NO_SITE : NO_SITE_MAIL] } : null;
    });
    const reachable = (p: Place) => !!(p.email || p.instagram || (country === 'CIS' && (p.telegram || p.whatsapp)));
    const noSite: Scored[] = all.filter((p) => !p.website && reachable(p)).map((p) => ({ ...p, russian: null, score: 5, why: [p.searched ? NO_SITE : 'нет сайта в данных карты (поиск недоступен, проверить вручную)'] }));
    return [...scored.filter((r): r is Scored => r !== null), ...noSite]
      .filter((r) => r.score >= 1 && reachable(r))
      // the Russian-speaking countries: a site that shows no Russian at all is not for a Russian letter
      .filter((r) => country !== 'CIS' || r.russian !== false)
      // a business that uses its site (a shop, ordering, ads, analytics) before one whose site nobody looks after
      .sort((a, b) => b.score + (b.activity ?? 0) - (a.score + (a.activity ?? 0)) || a.name.localeCompare(b.name))
      .slice(0, perCell);
  }

  /** Adds the new places as leads; ones we already know (same name and city, or the same site) are skipped. */
  private save(places: Scored[], city: string, niche: FinderNiche): number {
    const known = this.deps.db.prepare(`SELECT name, city, url FROM leads`).all() as { name: string; city: string; url: string }[];
    const names = new Set(known.map((l) => `${l.name}|${l.city}`.toLowerCase()));
    // the same site written with or without protocol, www or a trailing slash is one site
    const siteKey = (u: string) => u.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
    const urls = new Set(known.map((l) => siteKey(l.url)).filter(Boolean));
    const today = nowIso(this.deps.clock).slice(0, 10);
    const country = countryOf(findCity(city)!.state);
    let added = 0;
    for (const p of places) {
      const url = p.website || (p.instagram ? `https://instagram.com/${p.instagram}` : p.telegram ? `https://t.me/${p.telegram}` : '');
      const nameKey = `${p.name}|${city}`.toLowerCase();
      if (names.has(nameKey) || (url && urls.has(siteKey(url)))) continue;
      // remember what this batch has just added: OpenStreetMap often lists one business twice under slightly different names
      names.add(nameKey);
      if (url) urls.add(siteKey(url));
      this.addLead(leadFromPlace(p, url, city, niche, country, today));
      added += 1;
    }
    return added;
  }
}
