import { charOf } from '@shared/text';

/**
 * Front office (US local services): the pure part. What an AI assistant is asked, how the companies it recommends are
 * read from its answer, whether a company is among them, what a company's homepage says about how it answers clients,
 * and the words the caller (a friend in Florida) says on the phone.
 */

export interface FoNiche {
  id: string;
  ru: string;
  /** how a customer searches for it */
  search: string;
  /** the urgent need, as a customer would say it to an assistant */
  urgent: string;
}

/** Services where a missed call is a lost job: an AI front desk and AI visibility sell themselves here. */
export const FO_NICHES: FoNiche[] = [
  { id: 'carpet', ru: 'Чистка ковров', search: 'carpet cleaning', urgent: 'I need my carpets cleaned as soon as possible' },
  { id: 'hvac', ru: 'Кондиционеры (HVAC)', search: 'AC repair', urgent: 'My AC stopped working and the house is hot' },
  { id: 'plumber', ru: 'Сантехники', search: 'plumber', urgent: 'I have a leaking pipe and need a plumber now' },
  { id: 'water', ru: 'Последствия потопа', search: 'water damage restoration', urgent: 'My floor is flooded and I need water damage cleanup now' },
  { id: 'roofing', ru: 'Кровля', search: 'roofing company', urgent: 'My roof is leaking after the storm and I need a roofer' },
  { id: 'pest', ru: 'Борьба с вредителями', search: 'pest control', urgent: 'I found termites and roaches at home and need pest control' },
  { id: 'pool', ru: 'Обслуживание бассейнов', search: 'pool service', urgent: 'My pool turned green and I need a pool service' },
  { id: 'locksmith', ru: 'Слесари (замки)', search: 'locksmith', urgent: 'I am locked out of my house and need a locksmith now' },
  { id: 'garage', ru: 'Гаражные ворота', search: 'garage door repair', urgent: 'My garage door is stuck and will not open' },
  { id: 'cleaning', ru: 'Уборка домов', search: 'house cleaning service', urgent: 'I need a house cleaning service this week' },
  { id: 'electrician', ru: 'Электрики', search: 'electrician', urgent: 'Half of my house has no power and I need an electrician' },
  { id: 'moving', ru: 'Переезды', search: 'moving company', urgent: 'I need movers for this weekend' },
  // more trades where the owner is on a job when the phone rings (the demo knows each one)
  { id: 'appliance', ru: 'Ремонт техники', search: 'appliance repair', urgent: 'My refrigerator stopped cooling and I need appliance repair' },
  { id: 'tree', ru: 'Деревья (шторм)', search: 'tree service', urgent: 'A tree fell on my fence after the storm and I need a tree service' },
  { id: 'towing', ru: 'Эвакуаторы', search: 'towing company', urgent: 'My car broke down on the road and I need a tow truck now' },
  { id: 'autorepair', ru: 'Автосервисы', search: 'auto repair shop', urgent: 'My car is making a grinding noise and I need a mechanic' },
  { id: 'handyman', ru: 'Мастер на час', search: 'handyman', urgent: 'I need a handyman to fix a few things at home this week' },
  { id: 'junk', ru: 'Вывоз мусора', search: 'junk removal', urgent: 'I need old furniture removed from my garage this week' },
  { id: 'lawn', ru: 'Газоны', search: 'lawn care service', urgent: 'I need someone to take care of my lawn every week' },
  { id: 'mold', ru: 'Плесень', search: 'mold remediation', urgent: 'I found mold in my bathroom and need it removed' },
  { id: 'septic', ru: 'Септики', search: 'septic tank service', urgent: 'My septic tank is backing up' },
  { id: 'rental', ru: 'Управление арендой', search: 'vacation rental management', urgent: 'I own a vacation home near Disney and need a company to manage it' },
  { id: 'autoglass', ru: 'Автостёкла', search: 'auto glass repair', urgent: 'My windshield cracked and I need it replaced' },
  { id: 'washing', ru: 'Мойка давлением', search: 'pressure washing', urgent: 'I need my driveway and house pressure washed' },
];

export const FO_CITIES = [
  'Miami',
  'Tampa',
  'Orlando',
  'Jacksonville',
  'St. Petersburg',
  'Fort Lauderdale',
  'West Palm Beach',
  'Boca Raton',
  'Clearwater',
  'Sarasota',
  'Fort Myers',
  'Cape Coral',
  'Naples',
  'Lakeland',
  'Kissimmee',
  'Daytona Beach',
  'Port St. Lucie',
  'Gainesville',
  'Tallahassee',
  'Pensacola',
];

export const nicheOf = (id: string): FoNiche | undefined => FO_NICHES.find((n) => n.id === id);

/** The questions put to the assistant for one niche in one city: urgent, best, trusted. */
export function promptsFor(niche: FoNiche, city: string): string[] {
  return [
    `${niche.urgent} in ${city}, Florida. It is late evening. Which local companies can I call right now? Give company names.`,
    `What are the best ${niche.search} companies in ${city}, Florida? List the company names.`,
    `Recommend a reliable ${niche.search} company in ${city}, FL with good reviews.`,
  ];
}

const clean = (s: string): string =>
  s
    .replace(/\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/[*_`#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** A company name worth keeping: not a heading, a sentence or a generic phrase. */
function plausibleName(s: string): boolean {
  if (s.length < 3 || s.length > 70) return false;
  if (s.split(' ').length > 9) return false;
  if (/^(note|tip|tips|why|how|what|contact|call|address|phone|website|hours|services?|pros|cons|rating|reviews?|location|summary|conclusion|recommendation|key|important|price|cost|emergency|availability|open)\b/i.test(s)) return false;
  if (/[.!?]$/.test(s) && s.split(' ').length > 4) return false;
  // «Top-rated pool service companies in Fort Lauderdale», «Recommended Provider in Tampa», «24/7 emergency service»
  if (/^recommended\b|\b(companies|providers|contractors) (in|near|for|serving)\b|^24.7 [a-z ]+$/i.test(s)) return false;
  return /[A-Za-z]/.test(s);
}

/** The «Company» column of the answer's tables, or nothing when it has no such table («Feature | Details» is about one company). */
function namesInTables(answer: string): string[] {
  const cells = (line: string): string[] => line.trim().replace(/^\||\|$/g, '').split('|').map(clean);
  const lines = answer.split('\n');
  const out: string[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    if (!/^\s*\|?\s*:?-{2,}[\s|:-]*$/.test(lines[i]!) || !lines[i]!.includes('|')) continue;
    const column = cells(lines[i - 1]!).findIndex((h) => /\b(company|companies|business|provider|contractor|firm|name)\b/i.test(h));
    for (let k = i + 1; column >= 0 && k < lines.length && lines[k]!.includes('|'); k += 1) {
      const name = cells(lines[k]!)[column] ?? '';
      if (name.length >= 3 && name.length <= 90 && /[A-Za-z]/.test(name)) out.push(name);
    }
  }
  return out;
}

/**
 * The companies an answer recommends, in order: bold names first (assistants bold them), then the heads of list items
 * ("1. Name – …", "- Name (…)"). Duplicates and generic words are dropped.
 */
export function namesIn(answer: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const s = clean(raw).replace(/[:–—-]\s*$/, '').trim();
    const key = normName(s);
    if (!plausibleName(s) || !key || seen.has(key)) return;
    seen.add(key);
    out.push(s);
  };
  // a table of companies is the whole answer: the bold words and lists around it are its headings and advice
  const table = [...new Set(namesInTables(answer))];
  if (table.length) return table;
  for (const m of answer.matchAll(/\*\*([^*\n]{3,80})\*\*/g)) add(m[1]!);
  for (const line of answer.split('\n')) {
    if (line.includes('|')) continue;
    const m = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line);
    if (!m) continue;
    const head = m[1]!.replace(/\*\*/g, '').split(/\s[–—-]\s|:\s|\s\(|,\s/)[0] ?? '';
    add(head);
  }
  return out;
}

const STOP = new Set(['the', 'and', 'of', 'llc', 'inc', 'co', 'corp', 'company', 'companies', 'services', 'service', 'florida', 'fl', 'usa', 'us', 'pro', 'pros', 'group', 'solutions', 'by', 'a', 'an', 'at', 'in', 'local']);

/** A name reduced to its telling words (case, punctuation, legal and generic words off). */
export function normName(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w && !STOP.has(w))
    .join(' ');
}

const GENERIC = new Set('carpet carpets rug cleaning cleaners cleaner clean steam repair repairs plumbing plumber plumbers ac hvac air conditioning heating cooling roofing roofers roof pest control exterminator exterminators pool pools locksmith locksmiths lock garage door doors electric electrical electrician electricians moving movers water damage restoration emergency same day bay area house home maid maids residential commercial best'.split(' '));

/** A name's telling words glued together, to look for it inside a domain. */
export function compactName(name: string, city: string): string {
  const cityWords = new Set(normName(city).split(' '));
  return normName(name)
    .split(' ')
    .filter((w) => w && !cityWords.has(w) && !GENERIC.has(w))
    .join('');
}

/** The root of a domain without www and the zone: hydraglow.com → hydraglow. */
export function domainRoot(url: string): string {
  try {
    const h = new URL(url).hostname.replace(/^www\./, '');
    return h.split('.').slice(0, -1).join('.').replace(/[^a-z0-9]/g, '');
  } catch {
    return '';
  }
}

/**
 * Whether the company is among what the assistant recommended: the same telling words in a name, or its site among the
 * answer's sources, or its domain written in the answer. City words alone never make a match.
 */

export function mentioned(company: { name: string; website: string }, names: string[], answer: string, sourceUrls: string[], city: string): boolean {
  const cityWords = new Set(normName(city).split(' '));
  const full = normName(company.name);
  const mine = full.split(' ').filter((w) => !cityWords.has(w) && !GENERIC.has(w));
  const root = domainRoot(company.website);
  if (root && root.length >= 5) {
    if (sourceUrls.some((u) => domainRoot(u) === root)) return true;
    if (answer.toLowerCase().replace(/[^a-z0-9]/g, '').includes(root)) return true;
  }
  // a name made only of the city and the service ("Trent Carpet Cleaning") matches only itself
  // a recommended name written into the company's domain: «Heaven's Best» → halvernsbestcleaningtampa.com
  if (root && names.some((n) => compactName(n, city).length >= 6 && root.includes(compactName(n, city)))) return true;
  if (!mine.length) return names.some((n) => normName(n) === full);
  const joined = mine.join(' ');
  for (const n of names) {
    const theirs = normName(n)
      .split(' ')
      .filter((w) => !cityWords.has(w) && !GENERIC.has(w));
    if (!theirs.length) continue;
    const t = theirs.join(' ');
    if (t === joined || (joined.length >= 6 && t.includes(joined)) || (t.length >= 6 && joined.includes(t))) return true;
    const common = mine.filter((w) => theirs.includes(w)).length;
    if (common >= 2 && common / Math.max(mine.length, theirs.length) >= 0.6) return true;
  }
  return false;
}

/** Directories, social networks, big media and national chains: not a local company to call. */
const NOT_A_COMPANY =
  /(^|\.)(homeyou|findtrustedhelp|servicescout|poolservicescout|serviceagent|yelp|angi|angieslist|homeadvisor|thumbtack|bbb|facebook|instagram|nextdoor|yellowpages|mapquest|porch|houzz|expertise|threebestrated|google|apple|bing|reddit|linkedin|indeed|glassdoor|chamberofcommerce|manta|bizapedia|buildzoom|networx|fixr|homeguide|todayshomeowner|forbes|wikipedia|youtube|tripadvisor|x|twitter|tiktok|nerdwallet|lowes|homedepot|sears|stanleysteemer|chemdry|rotorooter|mrrooter|servpro|servicemaster|servicemasterclean|terminix|orkin|trulynolen|onehourheating|mrelectric|ars|mollymaid|merrymaids|twomenandatruck|uhaul|aaa|consumeraffairs|quora|craigslist|birdeye|superpages|citysearch|local|hotfrog|dexknows|zillow|realtor|bestprosintown|bestpickreports|upcity|clutch|trustpilot|groupon|amazon|walmart|costco|usnews|cnet|bobvila|thespruce|familyhandyman|healthline|wikihow|medium|pinterest|patch|tampabay|miamiherald|orlandosentinel|ksl|nytimes|wsj|gov|edu)\.[a-z.]+$/i;

export function isDirectory(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    return NOT_A_COMPANY.test(h) || /\.(gov|edu)$/.test(h);
  } catch {
    return true;
  }
}

export interface SiteSignals {
  /** says it works around the clock */
  h24: boolean;
  /** has online booking or scheduling */
  booking: boolean;
  /** has a chat widget */
  chat: boolean;
  /** already uses an AI or human answering service: a weaker prospect */
  answering: boolean;
  /** structured data for a local business (what search engines and assistants read) */
  schema: boolean;
  faq: boolean;
  // the site's own health (absent on companies read before the check existed: unknown, not a gap)
  /** served over https (browsers mark plain http "Not secure") */
  https?: boolean;
  /** built for phones (a viewport tag) */
  mobile?: boolean;
  /** the latest year in the © line, 0 when there is none */
  year?: number;
  /** how long the homepage took to arrive, ms */
  ms?: number;
  /** almost no text on the page (a placeholder or an image-only site) */
  thin?: boolean;
  /** a real browser looked at the page on a computer and on a phone; without it the caller gets only what the code says */
  seen?: boolean;
}

/** How a company's page looked in a real browser, as far as the call needs it. */
export interface SeenPage {
  url: string;
  html: string;
  text: string;
  /** the width the phone lays the page out in */
  phoneWidth: number;
}

/**
 * The signals of a page read by its code, corrected by the page as it was drawn. «They have no booking, no chat» must be
 * true for the owner who hears it: one witness, the code or the screen, is enough to say that something is there.
 */
export function signalsSeen(code: SiteSignals, page: SeenPage): SiteSignals {
  const drawn = readHomepage(page.html, page.url, page.url).signals;
  const years = [...page.text.matchAll(/(?:©|copyright)\s*(?:©\s*)?(?:\d{4}\s*[-–]\s*)?((?:19|20)\d{2})/gi)].map((m) => Number(m[1])).filter((y) => y <= THIS_YEAR);
  return {
    ...code,
    h24: code.h24 || drawn.h24,
    booking: code.booking || drawn.booking,
    chat: code.chat || drawn.chat,
    answering: code.answering || drawn.answering,
    schema: code.schema || drawn.schema,
    faq: code.faq || drawn.faq,
    https: page.url.startsWith('https:'),
    mobile: page.phoneWidth <= 600,
    year: Math.max(0, ...years),
    thin: page.text.replace(/\s+/g, ' ').trim().length < 600,
    seen: true,
  };
}

/** What the friend can sell; the call opens with the one the company needs most. Prices: FRIEND_KIT_EN.md. */
export type FoOfferId = 'frontdesk' | 'visibility' | 'website';
export const FO_OFFERS: Record<FoOfferId, { en: string; ru: string; price: string }> = {
  frontdesk: { en: 'AI Front Desk', ru: 'ИИ-ресепшн', price: '$497 setup + $297/mo' },
  visibility: { en: 'AI Visibility', ru: 'видимость в ИИ', price: '$397 setup + $247/mo' },
  website: { en: 'Website fix / rebuild', ru: 'починить / переделать сайт', price: 'fix from $39 · new website from $400' },
};
export interface FoOffer {
  main: FoOfferId;
  backup: FoOfferId;
  /** why this offer, in the caller's words (English) and for the owner (Russian) */
  whyEn: string;
  whyRu: string;
}

const THIS_YEAR = new Date().getFullYear();

/** The site's own problems, worst first, with how much each weighs for a website offer. */
function siteIssues(s: SiteSignals): { en: string; ru: string; w: number }[] {
  const out: { en: string; ru: string; w: number }[] = [];
  if (s.mobile === false) out.push({ en: "the website isn't built for phones", ru: 'сайт не сделан под телефон', w: 4 });
  if (s.https === false) out.push({ en: 'browsers mark the website "Not secure" (no https)', ru: 'браузер пишет «Не защищено» (нет https)', w: 3 });
  if (s.ms !== undefined && s.ms > 4000) out.push({ en: `the website takes about ${Math.round(s.ms / 1000)} seconds to open`, ru: `сайт открывается ~${Math.round(s.ms / 1000)} с`, w: 2 });
  if (s.year && s.year <= THIS_YEAR - 3) out.push({ en: `the website still says © ${s.year}, so it looks abandoned`, ru: `на сайте © ${s.year} — выглядит заброшенным`, w: 2 });
  if (s.thin) out.push({ en: 'the homepage has almost no text about the services', ru: 'на главной почти нет текста об услугах', w: 1 });
  return out;
}

/** Which offer to lead with: the biggest hole wins; the second biggest is the fallback when the owner says no. */
export function offerOf(aiAsked: number, aiMentioned: number, s: SiteSignals): FoOffer {
  const issues = siteIssues(s);
  const site = issues.reduce((a, x) => a + x.w, 0);
  const vis = (aiAsked > 0 ? (aiMentioned === 0 ? 4 : aiMentioned < aiAsked ? 2 : 0) : 0) + (s.schema ? 0 : 1);
  // the front desk is what we sell first: to everyone who does not answer every call already; the rest is the backup
  const desk = s.answering ? -5 : 100 + (s.h24 ? 0 : 2) + (s.booking ? 0 : 1) + (s.chat ? 0 : 1);
  const ranked = (
    [
      ['website', site >= 4 ? site + 1 : site - 2],
      ['frontdesk', desk],
      ['visibility', vis],
    ] as [FoOfferId, number][]
  ).sort((a, b) => b[1] - a[1]);
  const main = ranked[0]![0];
  const backup = ranked[1]![0];
  const why: Record<FoOfferId, [string, string]> = {
    website: [issues.slice(0, 2).map((x) => x.en).join('; ') || 'the website needs work', issues.slice(0, 2).map((x) => x.ru).join('; ') || 'сайт слабый'],
    visibility: [aiAsked && aiMentioned === 0 ? 'AI assistants recommend competitors, not them' : 'they show up in AI answers only sometimes', aiAsked && aiMentioned === 0 ? 'ИИ советует конкурентов, а их нет' : 'ИИ называет их не всегда'],
    frontdesk: [
      s.h24 ? 'the website promises 24/7: ask who really picks up while the crew is on a job' : 'the website says nothing about answering calls at night or on weekends',
      s.h24 ? 'на сайте обещано 24/7: спросить, кто на самом деле берёт трубку во время выезда' : 'на сайте ни слова о том, что звонки принимают вечером и в выходные',
    ],
  };
  return { main, backup, whyEn: why[main][0], whyRu: why[main][1] };
}

export interface Homepage {
  name: string;
  /** false when the name is only guessed from the domain (the page had no usable title) */
  nameSure: boolean;
  phone: string;
  email: string;
  signals: SiteSignals;
}

const decodeEntities = (s: string): string =>
  s
    .replace(/&#(\d+);/g, (whole, n: string) => charOf(Number(n), whole))
    .replace(/&#x([0-9a-f]+);/gi, (whole, n: string) => charOf(parseInt(n, 16), whole))
    .replace(/&rsquo;|&lsquo;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#0?39;|&apos;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#8211;|&ndash;/g, '–')
    .replace(/&#8212;|&mdash;/g, '—')
    .replace(/&#124;/g, '|');

/** A readable name from a domain when the page gives none: carpet-pros-fl.com → Carpet Pros Fl. */
export function prettyDomain(url: string): string {
  try {
    const h = new URL(url).hostname.replace(/^www\./, '').split('.').slice(0, -1).join(' ');
    return h.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim();
  } catch {
    return url;
  }
}

/** Area codes of Florida, and the ones each city of the list uses: a local firm answers on a local number. */
const FL_CODES = new Set('239 305 321 324 352 386 407 448 561 645 656 689 727 728 754 772 786 813 850 863 904 941 954'.split(' '));
const TOLL_FREE = new Set('800 833 844 855 866 877 888'.split(' '));
const CITY_CODES: Record<string, string[]> = {
  Miami: ['305', '786', '645'],
  Tampa: ['813', '656'],
  Orlando: ['407', '689', '321'],
  Jacksonville: ['904', '324'],
  'St. Petersburg': ['727', '813', '656'],
  'Fort Lauderdale': ['954', '754'],
  'West Palm Beach': ['561', '728'],
  'Boca Raton': ['561', '728'],
  Clearwater: ['727'],
  Sarasota: ['941'],
  'Fort Myers': ['239'],
  'Cape Coral': ['239'],
  Naples: ['239'],
  Lakeland: ['863'],
  Kissimmee: ['407', '689', '321'],
  'Daytona Beach': ['386'],
  'Port St. Lucie': ['772'],
  Gainesville: ['352'],
  Tallahassee: ['850', '448'],
  Pensacola: ['850', '448'],
};

/** Where a US phone number is from, for a company that says it works in `city`: its own city, elsewhere in Florida, toll-free, or another state. */
export function phoneRegion(phone: string, city: string): 'city' | 'florida' | 'tollfree' | 'far' | 'unknown' {
  const digits = phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  if (digits.length !== 10) return 'unknown';
  const code = digits.slice(0, 3);
  if (TOLL_FREE.has(code)) return 'tollfree';
  if ((CITY_CODES[city] ?? []).includes(code)) return 'city';
  return FL_CODES.has(code) ? 'florida' : 'far';
}

/** Words a lead-selling site is named with: the trade, the place and a promise, and nothing of its own. */
const GENERIC_WORDS = new Set(
  'the and of in near me best top local pro pros expert experts scout finder quotes quote directory guide hub connect match network emergency affordable cheap trusted home fl florida service services company companies contractor contractors repair repairs cleaning cleaners cleaner clean pool pools spa plumber plumbers plumbing roofing roofer roofers roof pest control exterminator exterminators electrician electricians electric electrical garage door doors carpet hvac ac air conditioning heating cooling locksmith locksmiths moving movers mover water damage restoration 24 7 247'.split(
    ' ',
  ),
);

/** A name made only of the trade and the city («Pool Cleaning in Fort Lauderdale», «Pool Service Scout»): how lead-selling sites call themselves. */
export function genericName(name: string, city: string): boolean {
  const cityWords = new Set(city.toLowerCase().replace(/\./g, '').split(/\s+/));
  const words = name
    .toLowerCase()
    .replace(/[.,'’|&/()!-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.length >= 2 && words.every((w) => GENERIC_WORDS.has(w) || cityWords.has(w) || w === 'st' || w === 'ft');
}

/**
 * Why a found «company» is probably not a local firm the friend should call: a number from another state, or a
 * trade-and-city name with a number that is not the city's own. Empty = looks like a real local company.
 * «Pool Service Scout» came with a New York number, «Pool Cleaning in Fort Lauderdale» with an Orlando one.
 */
export function notLocalReason(name: string, phone: string, city: string): string {
  const region = phoneRegion(phone, city);
  const code = phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '').slice(0, 3);
  if (region === 'far') return `номер не из Флориды (код ${code}): похоже на каталог или колл-центр`;
  if (genericName(name, city) && region !== 'city') return `название из одних общих слов и номер не этого города (код ${code}): похоже на сайт-посредник`;
  return '';
}

/** «Pool Service Company | Paxton Pool & Spa» → «Paxton Pool & Spa»: of the parts around a bar or a dash, the one that is not just the trade. */
export function brandPart(text: string): string {
  // «Orlando Plumber: Top Rated 24/7 Orlando Plumbing by Ellery Plumbing»: the firm signs itself at the end
  const by = /\bby ([A-Z][\w'’&. ]{2,40})$/.exec(text.trim());
  if (by && /[|:–—-]/.test(text)) return by[1]!.trim();
  const parts = text
    .split(/\s[|–—-]\s|\s\|\s?|\||:\s/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 3 && !/^(home|home page|welcome)$/i.test(p));
  if (parts.length < 2) return text.trim();
  // a part that names the trade, a promise or the place describes the firm; the part left over is its name
  const place = new RegExp(`\\b(${FO_CITIES.map((c) => c.replace(/\./g, '\\.?')).join('|')}|tampa bay|central florida|south florida|florida|fl|nationwide)\\b`, 'i');
  const describes = (p: string): boolean => /(cleaning|repair|service|services|company|contractor|installation|near me|emergency|24\/7|same-day|expert\b|leader|in [A-Z])/i.test(p) || place.test(p);
  return parts.find((p) => !describes(p)) ?? parts[0]!;
}

/** What a homepage tells: the company's name, a phone, an e-mail, how it answers clients and how healthy the site is.
 *  `finalUrl` is where the redirects ended (http or https), `ms` how long the page took. */
export function readHomepage(html: string, url: string, finalUrl = url, ms?: number): Homepage {
  const og = /<meta[^>]+property=["']og:site_name["'][^>]*content=(["'])(.{2,80}?)\1/i.exec(html)?.[2] ?? /<meta[^>]+content=(["'])(.{2,80}?)\1[^>]*property=["']og:site_name["']/i.exec(html)?.[2];
  const ld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => /"name"\s*:\s*"([^"]{2,80})"/.exec(m[1]!)?.[1]).find(Boolean);
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
  const fromTitle = decodeEntities(title)
    .split(/\s[|–—-]\s|\s\|\s?|\|/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 3);
  // the title often reads "Carpet Cleaning Tampa | Brand Name": the part that is not just the service and city wins
  const parts = fromTitle.filter((p) => !/^(home|home page|welcome)$/i.test(p));
  const brandish = parts.find((p) => !/(cleaning|repair|service|services|company|contractor|near me|in [A-Z])/i.test(p)) ?? parts[0] ?? '';
  const junk = (x: string | undefined): boolean => !x || x.length < 2 || /slider|untitled|coming soon|just another|wordpress|^home( page)?$|^index|^page\b|404|not found/i.test(x) || x.trim().endsWith('?') || x.trim().split(/\s+/).length > 9;
  const picked = [ld, og, brandish]
    .map((x) => (x ? brandPart(decodeEntities(x)).replace(/’/g, "'").replace(/^(home|welcome)\s*[-–—|:]\s*/i, '').replace(/\s*[-–—|:]\s*(home|welcome)$/i, '').trim() : x))
    .find((x) => !junk(x));
  const name = picked ?? prettyDomain(url);
  const tel = /href=["']tel:([+\d().\s-]{7,20})["']/i.exec(html)?.[1] ?? /\(?\b(\d{3})\)?[\s.-]?(\d{3})[\s.-](\d{4})\b/.exec(html.replace(/<[^>]+>/g, ' '))?.[0] ?? '';
  const phone = tel.replace(/[^\d+]/g, '').replace(/^\+?1(?=\d{10}$)/, '');
  const email = /href=["']mailto:([^"'?]+)/i.exec(html)?.[1] ?? /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.exec(html.replace(/<script\b[\s\S]*?<\/script\b[^>]*>/gi, ''))?.[0] ?? '';
  const text = html.replace(/<script\b[\s\S]*?<\/script\b[^>]*>/gi, ' ').replace(/<style\b[\s\S]*?<\/style\b[^>]*>/gi, ' ').replace(/<[^>]+>/g, ' ');
  return {
    name: name.slice(0, 80),
    nameSure: !!picked,
    phone: phone.length === 10 ? `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}` : phone,
    email: /\.(png|jpe?g|gif|webp|svg)$/i.test(email) || /example\.|sentry|wixpress|domain\.com/i.test(email) ? '' : email.toLowerCase(),
    signals: {
      h24: /24\s*\/\s*7|24 hours|24-hour|around the clock|open 24/i.test(text),
      booking: /book (online|now|an appointment|your)|schedule (online|now|service|your|an)|request an appointment|housecallpro|servicetitan|jobber\.com|calendly|setmore|getjobber|square\.site\/book|book\.servicem8|workiz/i.test(html),
      chat: /intercom|drift\.com|tawk\.to|livechat|podium|hatchapp|leadconnector|tidio|crisp\.chat|zendesk|olark|chatra|smartsupp|birdeye/i.test(html),
      answering: /smith\.ai|ruby\.com|goodcall|myaifrontdesk|rosie\.ai|dialzara|answerconnect|patlive|live answer|never (?:get )?(?:a )?voice ?mail|a (?:real|live) (?:person|human) (?:always )?answers|answering service|virtual receptionist|ai receptionist/i.test(html),
      schema: /"@type"\s*:\s*"(LocalBusiness|HomeAndConstructionBusiness|Plumber|HVACBusiness|Electrician|RoofingContractor|Locksmith|HousePainter|GeneralContractor|ProfessionalService|MovingCompany|PestControl|CleaningService)"/i.test(html),
      faq: /frequently asked|\bfaq\b/i.test(text),
      https: finalUrl.startsWith('https:'),
      mobile: /<meta[^>]+name=["']?viewport/i.test(html),
      year: Math.max(0, ...[...text.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?((?:19|20)\d{2})/gi)].map((m) => Number(m[1])).filter((y) => y <= THIS_YEAR)),
      ...(ms !== undefined ? { ms } : {}),
      thin: text.replace(/\s+/g, ' ').trim().length < 600,
    },
  };
}

/** How much this company needs us, 0–10: not recommended by AI weighs most; an answering service already in place lowers it. */
export function needScore(aiAsked: number, aiMentioned: number, s: SiteSignals): number {
  let n = 0;
  if (aiAsked > 0) n += aiMentioned === 0 ? 4 : aiMentioned < aiAsked ? 2 : 0;
  if (!s.h24) n += 2;
  if (!s.booking) n += 1;
  if (!s.chat) n += 1;
  if (!s.schema) n += 1;
  if (!s.faq) n += 1;
  if (s.answering) n -= 4;
  n += Math.min(3, Math.floor(siteIssues(s).reduce((a, x) => a + x.w, 0) / 2)); // a broken site is something to sell too
  return Math.max(0, Math.min(10, n));
}

/** The gaps in plain words for the caller (English) and for the owner (Russian). */
export function gapsOf(s: SiteSignals): { en: string[]; ru: string[] } {
  const en: string[] = [];
  const ru: string[] = [];
  if (!s.h24) {
    en.push('nothing on the website says calls are answered after hours');
    ru.push('нигде не сказано, что звонки принимают ночью');
  }
  if (!s.booking) {
    en.push('no online booking');
    ru.push('нет онлайн-записи');
  }
  if (!s.chat) {
    en.push('no chat on the website');
    ru.push('нет чата на сайте');
  }
  if (!s.schema) {
    en.push('the website has no business markup that AI assistants read');
    ru.push('нет разметки, которую читают ИИ-ассистенты');
  }
  if (s.answering) {
    en.push('they already use an answering service');
    ru.push('уже есть служба ответа на звонки');
  }
  for (const x of siteIssues(s)) {
    en.push(x.en);
    ru.push(x.ru);
  }
  return { en, ru };
}

/** The opening the caller says, built for the offer the company needs most (see offerOf). */
export function pitchOf(company: string, city: string, service: string, competitors: string[], mentionedCount: number, asked: number, offer: FoOffer): string {
  const rivals = competitors.slice(0, 3);
  const list = rivals.length > 1 ? `${rivals.slice(0, -1).join(', ')} and ${rivals[rivals.length - 1]}` : (rivals[0] ?? 'other companies');
  const article = /^([aeiou]|AC\b|HVAC\b)/i.test(service) ? 'an' : 'a';
  // what a customer looks for: «a plumber», «a roofing company», but «AC repair» (never «a plumber company»)
  const person = /^(plumber|electrician|locksmith|handyman)$|(company|shop)$/i.test(service);
  const sought = person ? `${article} ${service}` : service;
  const aiLine =
    asked === 0
      ? ''
      : mentionedCount === 0
        ? `I asked an AI assistant, the kind people now use instead of Google, for ${person ? sought : `${article} ${service} company`} in ${city}. It named ${list}. ${company} didn't come up.`
        : `${company} came up in ${mentionedCount} of ${asked} AI answers we checked for ${sought} in ${city}, so there's room to show up every time.`;
  if (offer.main === 'website')
    return `I pulled up ${company}'s website on my phone, and ${offer.whyEn}. Most people looking for ${sought} in ${city} search on their phone, so some leave before they ever call. We fix or rebuild websites for local service companies in about a week. Can I text you a quick example of what yours could look like?`;
  if (offer.main === 'visibility')
    return `${aiLine || `People in ${city} now ask AI assistants who to call for ${sought}.`} We get local companies recommended by those assistants, and we send a monthly report of where you show up and where competitors do. Can I text you what the assistant said about your area?`;
  const hook = aiLine ? `${aiLine} ` : '';
  return `${hook}Quick question: who picks up when someone calls ${company} after 6 pm or while your crew is on a job? We set up an AI receptionist that answers every call 24/7, books the job and sends you the details right away. I made a two-minute demo with your company's name in it. Can I text you the link?`;
}

const NL = String.fromCharCode(10);

/** The live demo of the company's own AI front desk (its name, city and services in the link). */
export const DEMO_BASE = 'https://ai-frontdesk-demo.pages.dev/';
export function demoUrl(p: { name: string; city: string; niche: string }): string {
  return `${DEMO_BASE}?${new URLSearchParams({ biz: p.name, city: p.city, niche: p.niche }).toString()}`;
}

/** The list the friend takes to the phone: who, the number, the site and the opening line. */
export function callSheet(rows: { name: string; niche: string; city: string; phone: string; website: string; aiMentioned: number; aiAsked: number; competitors: string[]; pitch: string; offer?: FoOffer }[]): string {
  return rows
    .map((p, i) => {
      const niche = nicheOf(p.niche)?.search ?? p.niche;
      const rivals = p.competitors.slice(0, 3).join(', ');
      return [
        `${i + 1}. ${p.name} — ${niche}, ${p.city}, FL`,
        `   Phone: ${p.phone}   Website: ${p.website}`,
        ...(p.offer ? [`   Offer: ${FO_OFFERS[p.offer.main].en} (${p.offer.whyEn}); if no: ${FO_OFFERS[p.offer.backup].en}`] : []),
        `   AI check: mentioned in ${p.aiMentioned} of ${p.aiAsked} answers${rivals ? `; AI recommends instead: ${rivals}` : ''}`,
        `   Opening: ${p.pitch}`,
        `   Their demo: ${demoUrl(p)}`,
      ].join(NL);
    })
    .join(NL + NL);
}
