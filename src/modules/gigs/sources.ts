import type { GigKind } from './contract';

/**
 * Public feeds only (RSS / JSON the sites publish for exactly this): no logins, no scraping of pages.
 * Each parser turns a feed body into plain listings; anything it does not understand is skipped.
 */
export interface RawGig {
  extId: string;
  title: string;
  company: string;
  url: string;
  budget: string;
  summary: string;
  kind: GigKind;
  postedAt: string | null;
  /** how many offers the listing already has (only where the board shows it) */
  offers?: number | null;
  category?: string;
}

export interface GigSource {
  id: string;
  label: string;
  url: string;
  parse(body: string): RawGig[];
  /** a paged list: the first `count` pages are read, with `pauseMs` between requests (the site's crawl delay) */
  pages?: { count: number; url(n: number): string; pauseMs: number };
  /** not read again sooner than this after a good read (a restart of the app must not hammer the site into HTTP 429) */
  minGapMs?: number;
  /** read through an API that needs the owner's key: Reddit closed its public feeds to readers without one on 17.11.2026 */
  auth?: 'reddit';
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** HTML (maybe escaped, maybe CDATA) → one line of text. */
export function plain(html: string, max = 400): string {
  const unwrapped = html.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const decoded = unwrapped.replace(/&(#?\w+);/g, (m, e: string) => ENTITIES[e] ?? (e.startsWith('#') && /^#\d+$/.test(e) ? String.fromCodePoint(Number(e.slice(1))) : m));
  // escaped markup arrives as text after the first decode, so strip tags once more
  const text = decoded.replace(/<[^>]*>/g, ' ').replace(/&(#?\w+);/g, (m, e: string) => ENTITIES[e] ?? m);
  return unmojibake(text.replace(/\s+/g, ' ').trim()).slice(0, max);
}

/** Some feeds (Remote OK) hand out UTF-8 that was read as Latin-1 once too often: "QuÃ©" → "Qué". */
function unmojibake(text: string): string {
  if (!/[ÃÂð]/.test(text)) return text;
  const fixed = Buffer.from(text, 'latin1').toString('utf8');
  return fixed.includes('�') ? text : fixed;
}

const tag = (block: string, name: string): string => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m ? m[1]!.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() : '';
};

const blocks = (body: string, name: string): string[] => body.match(new RegExp(`<${name}[\\s>][\\s\\S]*?</${name}>`, 'gi')) ?? [];

const isoOrNull = (value: unknown): string | null => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const asRows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : []);

const CONTRACT = /\b(contract|freelance|part[- ]time|one[- ]time|project[- ]based|gig)\b/i;
const kindOf = (...texts: string[]): GigKind => (CONTRACT.test(texts.join(' ')) ? 'contract' : 'job');

/** We Work Remotely: `Company: Role` titles, the region/type in `<region>`/`<type>`. */
export function parseWwr(body: string): RawGig[] {
  return blocks(body, 'item').flatMap((item) => {
    const raw = plain(tag(item, 'title'), 200);
    const url = tag(item, 'link') || tag(item, 'guid');
    if (!raw || !/^https?:\/\//.test(url)) return [];
    const [company, ...rest] = raw.split(': ');
    const title = rest.length ? rest.join(': ') : raw;
    const description = plain(tag(item, 'description'));
    return [{ extId: tag(item, 'guid') || url, title, company: rest.length ? company! : '', url, budget: '', summary: description, kind: kindOf(plain(tag(item, 'type')), title, description), postedAt: isoOrNull(tag(item, 'pubDate')) }];
  });
}

/** r/forhire: only `[Hiring]` posts are requests for work; `[For Hire]` are other freelancers. */
/**
 * A Reddit API listing (oauth.reddit.com, `raw_json=1`). With `hiringOnly`, only posts marked [Hiring] by title or flair:
 * the boards where people offer themselves too. The id keeps the feed's form (t3_…), so posts read before stay one row.
 */
export function parseRedditListing(body: string, hiringOnly: boolean): RawGig[] {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return [];
  }
  const children = (data as { data?: { children?: { data?: Record<string, unknown> }[] } } | null)?.data?.children;
  if (!Array.isArray(children)) return [];
  return children.flatMap((c) => {
    const d = c.data ?? {};
    const title = plain(str(d['title']), 200);
    const permalink = str(d['permalink']);
    const id = str(d['id']);
    if (!title || !permalink.startsWith('/') || !id) return [];
    if (hiringOnly && !/^\[?\s*hiring/i.test(title) && !/hiring/i.test(str(d['link_flair_text']))) return [];
    const created = Number(d['created_utc']);
    return [
      {
        extId: `t3_${id}`,
        title: title.replace(/^\[?\s*hiring\s*\]?\s*:?\s*/i, ''),
        company: '',
        url: `https://www.reddit.com${permalink}`,
        budget: '',
        summary: plain(str(d['selftext'])),
        kind: 'request' as const,
        postedAt: Number.isFinite(created) && created > 0 ? new Date(created * 1000).toISOString() : null,
      },
    ];
  });
}

export function parseRemoteOk(body: string): RawGig[] {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return [];
  }
  return asRows(data).flatMap((r) => {
    const url = str(r['url']);
    const title = plain(str(r['position']), 200);
    if (!title || !/^https?:\/\//.test(url)) return [];
    const min = Number(r['salary_min']);
    const max = Number(r['salary_max']);
    const description = plain(str(r['description']));
    const tags = Array.isArray(r['tags']) ? (r['tags'] as unknown[]).map(str).join(' ') : '';
    return [{ extId: str(r['id']) || url, title, company: plain(str(r['company']), 100), url, budget: min > 0 ? `$${min}${max > 0 ? `–${max}` : ''}/год` : '', summary: `${tags} ${description}`.trim().slice(0, 400), kind: kindOf(title, tags, description), postedAt: isoOrNull(r['date']) }];
  });
}

export function parseRemotive(body: string): RawGig[] {
  let data: unknown;
  try {
    data = (JSON.parse(body) as { jobs?: unknown }).jobs;
  } catch {
    return [];
  }
  return asRows(data).flatMap((r) => {
    const url = str(r['url']);
    const title = plain(str(r['title']), 200);
    if (!title || !/^https?:\/\//.test(url)) return [];
    return [{ extId: str(r['id']) || url, title, company: plain(str(r['company_name']), 100), url, budget: plain(str(r['salary']), 80), summary: plain(str(r['description'])), kind: kindOf(str(r['job_type']).replace('_', ' '), title), postedAt: isoOrNull(r['publication_date']) }];
  });
}

export function parseJobicy(body: string): RawGig[] {
  let data: unknown;
  try {
    data = (JSON.parse(body) as { jobs?: unknown }).jobs;
  } catch {
    return [];
  }
  return asRows(data).flatMap((r) => {
    const url = str(r['url']);
    const title = plain(str(r['jobTitle']), 200);
    if (!title || !/^https?:\/\//.test(url)) return [];
    const min = Number(r['annualSalaryMin'] ?? r['salaryMin']);
    const max = Number(r['annualSalaryMax'] ?? r['salaryMax']);
    const type = Array.isArray(r['jobType']) ? (r['jobType'] as unknown[]).map(str).join(' ') : str(r['jobType']);
    return [{ extId: str(r['id']) || url, title, company: plain(str(r['companyName']), 100), url, budget: min > 0 ? `${min}${max > 0 ? `–${max}` : ''} ${str(r['salaryCurrency'])}`.trim() : '', summary: plain(str(r['jobExcerpt'])), kind: kindOf(type, title), postedAt: isoOrNull(r['pubDate']) }];
  });
}

export function parseWorkingNomads(body: string): RawGig[] {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return [];
  }
  return asRows(data).flatMap((r) => {
    const url = str(r['url']);
    const title = plain(str(r['title']), 200);
    if (!title || !/^https?:\/\//.test(url)) return [];
    return [{ extId: url, title, company: plain(str(r['company_name']), 100), url, budget: '', summary: `${str(r['tags'])} ${plain(str(r['description']))}`.trim().slice(0, 400), kind: kindOf(title, str(r['category_name'])), postedAt: isoOrNull(r['pub_date']) }];
  });
}

/**
 * Useme: the public list of open orders (`/pl/jobs/`, allowed by the site's robots.txt, which asks for a pause of 10 s between requests).
 * Every order here is a direct request for work, and the list shows how many offers it already has.
 */
export function parseUseme(body: string): RawGig[] {
  return (body.match(/<article class="job">[\s\S]*?<\/article>/g) ?? []).flatMap((card) => {
    const link = /<a href="(\/pl\/jobs\/[^"]+,(\d+)\/)"[^>]*job__title/.exec(card);
    if (!link) return [];
    const title = plain(/job__title[^>]*>([\s\S]*?)<\/a>/.exec(card)?.[1] ?? '', 200);
    if (!title) return [];
    const offers = /job__header-details--offers[\s\S]*?<span>\s*(\d+)\s*<\/span>/.exec(card)?.[1];
    const skills = [...card.matchAll(/class="tag tag--jobs"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => plain(m[1]!, 60)).filter(Boolean);
    const category = plain(/href="\/pl\/jobs\/category\/[^"]*"[^>]*>\s*<p>([\s\S]*?)<\/p>/.exec(card)?.[1] ?? '', 80);
    const text = plain(/<p class="mb-0 pb-0">([\s\S]*?)<\/p>/.exec(card)?.[1] ?? '', 360);
    const budget = plain(/job__budget-value[^>]*>([\s\S]*?)<\/span>/.exec(card)?.[1] ?? '', 60);
    return [
      {
        extId: link[2]!,
        title,
        company: plain(/<strong aria-label="([^"]*)"/.exec(card)?.[1] ?? '', 80),
        url: `https://useme.com${link[1]!}`,
        budget: /negocjacji/i.test(budget) ? '' : budget,
        summary: [category, skills.join(', '), text].filter(Boolean).join(' · ').slice(0, 480),
        kind: 'request' as const,
        postedAt: null,
        offers: offers === undefined ? null : Number(offers),
        category,
      },
    ];
  });
}

/**
 * Baza Konkurencyjności: the public register of «zapytania ofertowe» (firms spending EU grants must ask for offers in
 * public). Every listing is an invitation to send an offer, so in Poland it is the lawful way in (no cold e-mail).
 * Read through the site's own JSON search, no login; offers are sent the way each listing says (often on the platform).
 */
export function parseBaza(body: string): RawGig[] {
  let items: unknown;
  try {
    items = (JSON.parse(body) as { data?: { advertisements?: unknown } }).data?.advertisements;
  } catch {
    return [];
  }
  if (!Array.isArray(items)) return [];
  return items.flatMap((raw) => {
    const r = raw as Record<string, unknown>;
    // fields can come as null, numbers or lists (a place with several voivodeships): take text only
    const text = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(', ') : '');
    const a = { id: typeof r['id'] === 'number' ? r['id'] : 0, title: text(r['title']), content: text(r['content']), advertiser_name: text(r['advertiser_name']), publication_date: text(r['publication_date']), submission_deadline: text(r['submission_deadline']), fulfillment_place: text(r['fulfillment_place']) };
    if (!a.id || !a.title) return [];
    // the search matches any «strona internetowa», even the firm's own address in its contact line: keep only listings
    // that order the work (a site, a shop, a landing page, a logo or a visual identity)
    const said = plain(`${a.title} ${a.content}`, 2000).replace(/strona internetowa\s*:\s*\S+/gi, ' ');
    if (!BAZA_WORK.test(said)) return [];
    const deadline = a.submission_deadline ? `oferty do ${a.submission_deadline.slice(0, 16)}` : '';
    return [
      {
        extId: String(a.id),
        title: plain(a.title, 200),
        company: plain(a.advertiser_name, 80),
        url: `https://bazakonkurencyjnosci.funduszeeuropejskie.gov.pl/ogloszenia/${a.id}`,
        budget: '',
        summary: [deadline, plain(a.fulfillment_place, 60), plain(a.content, 360)].filter(Boolean).join(' · ').slice(0, 480),
        kind: 'request' as const,
        postedAt: a.publication_date ? `${a.publication_date}T00:00:00.000Z` : null,
        offers: null,
        category: 'zapytanie ofertowe',
      },
    ];
  });
}

const BAZA_WORK =
  /(stron(?:a|y|ę|ie|ą)\s+(?:internetow|www|sprzeda)|serwis(?:u)?\s+(?:internetow|www)|portal(?:u)?\s+internetow|sklep(?:u|em)?\s+internetow|platform\w*\s+e-?commerce|e-?commerce|landing\s*page|witryn|identyfikacj\w*\s+wizualn|logotyp|\blogo\b|księg\w*\s+znaku|brand\s*book)/i;
const BAZA = (q: string) => `https://bazakonkurencyjnosci.funduszeeuropejskie.gov.pl/api/announcements/search?page=1&limit=50&sort=default&query=${encodeURIComponent(q)}&status%5B0%5D=PUBLISHED`;

const ALL_SOURCES: readonly GigSource[] = [
  {
    id: 'useme',
    label: 'Useme · zlecenia',
    url: 'https://useme.com/pl/jobs/',
    parse: parseUseme,
    pages: { count: 3, url: (n) => (n === 1 ? 'https://useme.com/pl/jobs/' : `https://useme.com/pl/jobs/?page=${n}`), pauseMs: process.env['VITEST'] ? 0 : 10_500 },
    minGapMs: process.env['VITEST'] ? 0 : 900_000,
  },
  { id: 'baza-strona', label: 'Baza Konkurencyjności · strona www', url: BAZA('strona internetowa'), parse: parseBaza },
  { id: 'baza-sklep', label: 'Baza Konkurencyjności · sklep internetowy', url: BAZA('sklep internetowy'), parse: parseBaza },
  { id: 'baza-identyfikacja', label: 'Baza Konkurencyjności · identyfikacja wizualna', url: BAZA('identyfikacja wizualna'), parse: parseBaza },
  { id: 'wwr-programming', label: 'We Work Remotely · код', url: 'https://weworkremotely.com/categories/remote-programming-jobs.rss', parse: parseWwr },
  { id: 'wwr-design', label: 'We Work Remotely · дизайн', url: 'https://weworkremotely.com/categories/remote-design-jobs.rss', parse: parseWwr },
  { id: 'remoteok', label: 'Remote OK', url: 'https://remoteok.com/api', parse: parseRemoteOk },
  { id: 'remotive-dev', label: 'Remotive · код', url: 'https://remotive.com/api/remote-jobs?category=software-dev&limit=100', parse: parseRemotive },
  { id: 'remotive-design', label: 'Remotive · дизайн', url: 'https://remotive.com/api/remote-jobs?category=design&limit=100', parse: parseRemotive },
  { id: 'jobicy', label: 'Jobicy', url: 'https://jobicy.com/api/v2/remote-jobs?count=50', parse: parseJobicy },
  { id: 'workingnomads', label: 'Working Nomads', url: 'https://www.workingnomads.com/api/exposed_jobs/', parse: parseWorkingNomads },
  // Reddit through its API with the owner's app key (Настройки → Секреты → «Приложение Reddit»); without a key they wait
  { id: 'reddit-forhire', label: 'Reddit r/forhire', url: 'https://oauth.reddit.com/r/forhire/new?limit=100&raw_json=1', parse: (b) => parseRedditListing(b, true), auth: 'reddit' },
  { id: 'reddit-freelance', label: 'Reddit r/freelance_forhire', url: 'https://oauth.reddit.com/r/freelance_forhire/new?limit=100&raw_json=1', parse: (b) => parseRedditListing(b, true), auth: 'reddit' },
  {
    id: 'reddit-owners',
    label: 'Reddit · владельцы ищут сайт (r/smallbusiness, r/sweatystartup, r/Entrepreneur)',
    url: `https://oauth.reddit.com/r/smallbusiness+sweatystartup+Entrepreneur/search?q=${encodeURIComponent('title:(website OR "web designer" OR "web developer" OR landing OR shopify OR wordpress OR squarespace OR wix)')}&restrict_sr=1&sort=new&t=week&limit=50&raw_json=1`,
    parse: (b) => parseRedditListing(b, false),
    auth: 'reddit',
  },
];

/**
 * The feeds REVERSE reads. The Reddit boards need the owner's API key; without one (20.11.2026, Lelouch: Reddit gives
 * API access only on an application, which he cannot make) they are neither read nor listed — see service.ts.
 */
export const GIG_SOURCES: readonly GigSource[] = ALL_SOURCES;

/** What we sell: a listing that mentions these is worth a look. Weights: a hit in the title counts double. */
const TOPICS: readonly RegExp[] = [
  /\b(web ?site|web ?design(er)?|landing( page)?|web ?developer|front[- ]?end)\b/i,
  /\b(wordpress|shopify|webflow|woocommerce|squarespace|wix)\b/i,
  /\b(react|next\.?js|three\.?js|webgl|typescript|javascript|tailwind)\b/i,
  /\b(ui\/?ux|figma|logo|brand(ing)?|identity|mockup)\b/i,
  /\b(3d|blender|animation|motion)\b/i,
  /\b(automation|scrap(er|ing)|web ?scraper|chat ?bot|telegram bot|discord bot|api integration|zapier|n8n)\b/i,
  /\b(data (cleaning|entry)|spreadsheet|csv|crm)\b/i,
  // the same topics in Polish (Useme)
  /(stron(a|ę|y|ie|ą)\s+(internetow|www|firmow)|strony www|sklep(u|em)?\s+internetow|witryn|landing|wordpress|woocommerce|elementor|shoper|prestashop|programist|front-?end)/i,
  /(logo|logotyp|wektoryzacj|identyfikacj|branding|projekt(u|y)?\s+graficzn|baner|makiet)/i,
  /(animacj|\b3d\b|blender|motion)/i,
  /(automatyzacj|skrypt|scrap|integracj|zapier|n8n|chatbot|\bbot\b|aplikacj|panel (admin|klienta)|audyt(u)? (strony|seo))/i,
  /(rezerwacj|booking|system (zamówie|zapis)|kalendarz (online|rezerw))/i,
];

/** Work we do not sell: a title like this weighs the listing down even when it names a site or SEO in passing. */
const OFF_PROFILE =
  /(copywrit|redakcj|artyku[łl]|tekst(y|ów)? (sprzedażow|seo|reklamow)|opisy produkt|wpisy na bloga|tłumacz|korekt|telemarket|call ?center|cold ?call|umawian|zapraszani|spotka[ńn]|obsług[aię] klient|lektor|montaż|montażyst|wideo|video|film|reels|\bugc\b|(^|\s)fotograf(\s|$)|sesj[aię] zdj|księgow|rekrutac|social media|prowadzeni[ea] (profil|fanpage)|marketing|kampani|meta ads|google ads|wikipedi|handlowc|pozyskiwani[ea] klient|podkład|rapidograf|kalce)/i;

/**
 * What a title has to name for the listing to count as our kind of work (sites, shops, WordPress, logos, scripts and integrations).
 * A listing whose title names none of it can still score a point or two from its description, but never rises above them.
 */
const CORE_TITLE =
  /(stron[aęyiąo]?\b|\bwww\b|witryn|landing|wordpress|woocommerce|elementor|shoper|prestashop|shopify|webflow|sklep|szablon|motyw|logo|logotyp|wektoryzacj|identyfikacj|branding|baner|makiet|projekt (graficzn|menu|ulotk|plakat|etykiet)|plakat|ulotk|front-?end|programist|automatyzacj|skrypt|scrap|integracj|zapier|n8n|chatbot|\bbot\b|aplikacj|panel|\bapi\b|crm|audyt|rezerwacj|system (zamówie|zapis)|\b(web ?site|web ?design(er)?|landing page|developer|react|next\.?js|three\.?js|webgl|typescript|javascript|figma|ui\/?ux|automation|scraper|integration|shop|store|e-?commerce)\b)/i;

/** A title that names a site or a shop is about building one, so a photo/video studio's website is not video work. */
const SITE_NOUN = /(^|[^a-ząćęłńóśźż])(stron[aęy]|sklep\w*|witryn\w*|landing|website)(?![a-ząćęłńóśźż])/i;
const MEDIA_WORDS = /(wideo|video|film\w*|reels|fotograf\w*|sesj\w*)/gi;

/** Senior positions want years of employment history; a freelancer's portfolio does not answer that. */
const SENIOR = /\b(senior|sr\.?|staff|principal|lead|head of|director|manager|architect|vp)\b/i;

/**
 * How much a listing is worth a look: topics we sell (a hit in the title counts double), then a
 * project/contract or a direct request weighs more than a job, a senior title weighs less.
 * 0 = off-topic, hidden by default. A direct request ("[Hiring] …") always shows up.
 */
export function scoreGig(title: string, summary: string, kind: GigKind = 'job'): number {
  let score = 0;
  for (const topic of TOPICS) {
    if (topic.test(title)) score += 2;
    else if (topic.test(summary)) score += 1;
  }
  if (score > 0) {
    if (kind === 'contract') score += 2;
    if (kind === 'request') score += 3;
    if (SENIOR.test(title)) score -= 1;
    if (OFF_PROFILE.test(SITE_NOUN.test(title) ? title.replace(MEDIA_WORDS, ' ') : title)) score = Math.min(score - 4, 1);
    // the title names nothing we sell: the description alone does not make it our work
    else if (!CORE_TITLE.test(title)) score = Math.min(score, 2);
  }
  if (kind === 'request') score = Math.max(score, 1);
  return Math.max(score, 0);
}
