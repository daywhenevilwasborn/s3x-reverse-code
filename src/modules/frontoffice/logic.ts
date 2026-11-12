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
  return /[A-Za-z]/.test(s);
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
  for (const m of answer.matchAll(/\*\*([^*\n]{3,80})\*\*/g)) add(m[1]!);
  for (const line of answer.split('\n')) {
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

/** The root of a domain without www and the zone: hydramaxx.com → hydramaxx. */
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
  /(^|\.)(yelp|angi|angieslist|homeadvisor|thumbtack|bbb|facebook|instagram|nextdoor|yellowpages|mapquest|porch|houzz|expertise|threebestrated|google|apple|bing|reddit|linkedin|indeed|glassdoor|chamberofcommerce|manta|bizapedia|buildzoom|networx|fixr|homeguide|todayshomeowner|forbes|wikipedia|youtube|tripadvisor|x|twitter|tiktok|nerdwallet|lowes|homedepot|sears|stanleysteemer|chemdry|rotorooter|mrrooter|servpro|servicemaster|servicemasterclean|terminix|orkin|trulynolen|onehourheating|mrelectric|ars|mollymaid|merrymaids|twomenandatruck|uhaul|aaa|consumeraffairs|quora|craigslist|birdeye|superpages|citysearch|local|hotfrog|dexknows|zillow|realtor|bestprosintown|bestpickreports|upcity|clutch|trustpilot|groupon|amazon|walmart|costco|usnews|cnet|bobvila|thespruce|familyhandyman|healthline|wikihow|medium|pinterest|patch|tampabay|miamiherald|orlandosentinel|ksl|nytimes|wsj|gov|edu)\.[a-z.]+$/i;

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
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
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

/** What a homepage tells: the company's name, a phone, an e-mail and how it answers clients. */
export function readHomepage(html: string, url: string): Homepage {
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
  const junk = (x: string | undefined): boolean => !x || x.length < 2 || /slider|untitled|coming soon|just another|wordpress|^home( page)?$|^index|^page\b|404|not found/i.test(x);
  const picked = [ld, og, brandish]
    .map((x) => (x ? decodeEntities(x).replace(/’/g, "'").replace(/^(home|welcome)\s*[-–—|:]\s*/i, '').replace(/\s*[-–—|:]\s*(home|welcome)$/i, '').trim() : x))
    .find((x) => !junk(x));
  const name = picked ?? prettyDomain(url);
  const tel = /href=["']tel:([+\d().\s-]{7,20})["']/i.exec(html)?.[1] ?? /\(?\b(\d{3})\)?[\s.-]?(\d{3})[\s.-](\d{4})\b/.exec(html.replace(/<[^>]+>/g, ' '))?.[0] ?? '';
  const phone = tel.replace(/[^\d+]/g, '').replace(/^\+?1(?=\d{10}$)/, '');
  const email = /href=["']mailto:([^"'?]+)/i.exec(html)?.[1] ?? /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.exec(html.replace(/<script[\s\S]*?<\/script>/gi, ''))?.[0] ?? '';
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
  return {
    name: name.slice(0, 80),
    nameSure: !!picked,
    phone: phone.length === 10 ? `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}` : phone,
    email: /\.(png|jpe?g|gif|webp|svg)$/i.test(email) || /example\.|sentry|wixpress|domain\.com/i.test(email) ? '' : email.toLowerCase(),
    signals: {
      h24: /24\s*\/\s*7|24 hours|24-hour|around the clock|open 24/i.test(text),
      booking: /book (online|now|an appointment|your)|schedule (online|now|service|your|an)|request an appointment|housecallpro|servicetitan|jobber\.com|calendly|setmore|getjobber|square\.site\/book|book\.servicem8|workiz/i.test(html),
      chat: /intercom|drift\.com|tawk\.to|livechat|podium|hatchapp|leadconnector|tidio|crisp\.chat|zendesk|olark|chatra|smartsupp|birdeye/i.test(html),
      answering: /smith\.ai|ruby\.com|goodcall|myaifrontdesk|rosie\.ai|dialzara|answerconnect|patlive/i.test(html),
      schema: /"@type"\s*:\s*"(LocalBusiness|HomeAndConstructionBusiness|Plumber|HVACBusiness|Electrician|RoofingContractor|Locksmith|HousePainter|GeneralContractor|ProfessionalService|MovingCompany|PestControl|CleaningService)"/i.test(html),
      faq: /frequently asked|\bfaq\b/i.test(text),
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
  return Math.max(0, Math.min(10, n));
}

/** The gaps in plain words for the caller (English) and for the owner (Russian). */
export function gapsOf(s: SiteSignals): { en: string[]; ru: string[] } {
  const en: string[] = [];
  const ru: string[] = [];
  if (!s.h24) {
    en.push('nothing on the site says calls are answered after hours');
    ru.push('нигде не сказано, что звонки принимают ночью');
  }
  if (!s.booking) {
    en.push('no online booking');
    ru.push('нет онлайн-записи');
  }
  if (!s.chat) {
    en.push('no chat on the site');
    ru.push('нет чата на сайте');
  }
  if (!s.schema) {
    en.push('the site has no business markup that AI assistants read');
    ru.push('нет разметки, которую читают ИИ-ассистенты');
  }
  if (s.answering) {
    en.push('they already use an answering service');
    ru.push('уже есть служба ответа на звонки');
  }
  return { en, ru };
}

/** The opening the caller says, built from what the assistant answered and what the site lacks. */
export function pitchOf(company: string, city: string, service: string, competitors: string[], mentionedCount: number, asked: number, gapsEn: string[]): string {
  const rivals = competitors.slice(0, 3);
  const list = rivals.length > 1 ? `${rivals.slice(0, -1).join(', ')} and ${rivals[rivals.length - 1]}` : (rivals[0] ?? 'other companies');
  const ai =
    asked === 0
      ? ''
      : mentionedCount === 0
        ? `I asked an AI assistant, the kind people now use instead of Google, for ${/^([aeiou]|AC\b|HVAC\b)/i.test(service) ? 'an' : 'a'} ${service} company in ${city}. It named ${list}. ${company} didn't come up.`
        : `${company} came up in ${mentionedCount} of ${asked} AI answers we checked for ${service} in ${city}, so there's room to show up every time.`;
  const gaps = gapsEn.length ? ` Also, ${gapsEn.slice(0, 2).join(' and ')}.` : '';
  return `${ai}${gaps} We set up an AI front desk that picks up every call 24/7 and books the job, and we get you recommended by AI assistants. Can I send you a two-minute demo?`.trim();
}

const NL = String.fromCharCode(10);

/** The live demo of the company's own AI front desk (its name, city and services in the link). */
export const DEMO_BASE = 'https://ai-frontdesk-demo.pages.dev/';
export function demoUrl(p: { name: string; city: string; niche: string }): string {
  return `${DEMO_BASE}?${new URLSearchParams({ biz: p.name, city: p.city, niche: p.niche }).toString()}`;
}

/** The list the friend takes to the phone: who, the number, the site and the opening line. */
export function callSheet(rows: { name: string; niche: string; city: string; phone: string; website: string; aiMentioned: number; aiAsked: number; competitors: string[]; pitch: string }[]): string {
  return rows
    .map((p, i) => {
      const niche = nicheOf(p.niche)?.search ?? p.niche;
      const rivals = p.competitors.slice(0, 3).join(', ');
      return [
        `${i + 1}. ${p.name} — ${niche}, ${p.city}, FL`,
        `   Phone: ${p.phone}   Site: ${p.website}`,
        `   AI check: mentioned in ${p.aiMentioned} of ${p.aiAsked} answers${rivals ? `; AI recommends instead: ${rivals}` : ''}`,
        `   Opening: ${p.pitch}`,
        `   Their demo: ${demoUrl(p)}`,
      ].join(NL);
    })
    .join(NL + NL);
}
