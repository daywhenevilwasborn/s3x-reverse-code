/**
 * The buying-signal shape and its thresholds, safe for the renderer (no Node imports): signals.ts reads them in the
 * main process, the lead card shows them.
 */
export interface SiteSignals {
  /** a Google Ads conversion tag on the page: they paid for clicks at some time (whether today, the tag does not say) */
  googleAds: boolean;
  /** a Meta (Facebook/Instagram) pixel: they advertised there at some time */
  metaAds: boolean;
  /** schema.org types in the page's JSON-LD (empty = none: AI search and Google get no structured facts) */
  schema: string[];
  /** AI crawlers that robots.txt shuts out of the whole site */
  aiBlocked: string[];
  /** who made the site, as its own footer credits it (an agency already has the account) */
  agency: string | null;
  /** words a visitor (or a crawler that runs no JavaScript) reads on the page; -1 = the site did not answer */
  words: number;
  /** the page has a visible main heading */
  h1: boolean;
  /** old software the page shows to everyone («WordPress 5.8», «jQuery 1.12.4»): a security reason to write */
  outdated?: string[];

  /*
   * How much the business USES its site (
   * 90 US letters to cafés and bakeries, 0 replies). Read from the home page: a shop with a cart, online ordering,
   * analytics, a newsletter form, a live chat. The ones below that need another request come from trafficBatch.
   */
  /** a shop with a cart on the site (the platform): they sell through it */
  store?: string | null;
  /** online ordering through the site (Toast, ChowNow, Square, …) */
  ordering?: string | null;
  /** web analytics on the page (Google Analytics / Tag Manager, …): someone looks at the numbers */
  analytics?: boolean;
  /** a newsletter / e-mail capture (Klaviyo, Mailchimp, …): they collect customers through the site */
  newsletter?: boolean;
  /** a live chat on the site */
  chat?: boolean;
  /**
   * Real visits by Chrome users, as Google's Chrome UX Report knows them: 'yes' = the site has enough traffic for Google
   * to publish field data, 'no' = too few visits for that. Unset = not asked yet.
   */
  traffic?: 'yes' | 'no';
  /** the newest page date in the site's sitemap (YYYY-MM-DD): the site is kept up */
  fresh?: string | null;
  /** products in a Shopify store (its public products.json) */
  products?: number;
  /** when trafficBatch looked (YYYY-MM-DD) */
  activityAt?: string;
  /**
   * How the site behaves for its real visitors on phones (Chrome UX Report, 75th percentile of the last 28 days): seconds
   * until the main content shows (LCP) and milliseconds until a tap gets an answer (INP). The owner sees the same numbers
   * on pagespeed.web.dev under «Discover what your real users are experiencing». Unset = not asked yet; null = too few
   * phone visits for Google to say.
   */
  field?: FieldSpeed | null;
}

export interface FieldSpeed {
  /** seconds, one decimal */
  lcp: number | null;
  /** milliseconds */
  inp: number | null;
  /** YYYY-MM-DD the numbers were read */
  at: string;
}

/** Google's own «poor» lines (web.dev/vitals): over 4 s to the main content, over 500 ms to answer a tap. */
export const FIELD_POOR = { lcp: 4, inp: 500 } as const;

/** What is poor for the real visitors, the main content first; null = nothing Google calls poor. */
export function fieldSlowness(f: FieldSpeed | null | undefined): 'lcp' | 'inp' | null {
  if (!f) return null;
  if (f.lcp !== null && f.lcp > FIELD_POOR.lcp) return 'lcp';
  if (f.inp !== null && f.inp > FIELD_POOR.inp) return 'inp';
  return null;
}

/** Under this many words the page is a JavaScript shell: assistants that read without running scripts see it empty. */
export const THIN_WORDS = 60;

const DAY = 86_400_000;

/**
 * How much a business uses its site, 0..~14, with the reasons in Russian for the lead card and the writers. Real traffic
 * (Google's field data) weighs most, then money spent on ads, then selling through the site, then upkeep.
 */
export function activityOf(s: SiteSignals | null | undefined, today = new Date()): { score: number; why: string[] } {
  if (!s) return { score: 0, why: [] };
  // the home page did not answer us (words -1): its traces say nothing, but Google's traffic and the sitemap still do
  // (Vesper Physical Therapy refuses our reader, Google sees real visits)
  const page = s.words >= 0;
  let score = 0;
  const why: string[] = [];
  if (s.traffic === 'yes') {
    score += 4;
    why.push('живой трафик (у Google есть данные о посещениях)');
  }
  if (page && s.googleAds && s.metaAds) {
    score += 4;
    why.push('метки рекламы Google и Meta');
  } else if (page && s.googleAds) {
    score += 3;
    why.push('метка рекламы Google');
  } else if (page && s.metaAds) {
    score += 2;
    why.push('пиксель Meta (реклама/ретаргет)');
  }
  if (page && s.store) {
    score += 2;
    why.push(`продаёт через сайт (${s.store}${s.products ? `, товаров ${s.products}` : ''})`);
    if ((s.products ?? 0) >= 20) score += 1;
  }
  if (page && s.ordering) {
    score += 2;
    why.push(`заказы онлайн (${s.ordering})`);
  }
  if (page && s.newsletter) {
    score += 1;
    why.push('собирает почты (рассылка)');
  }
  if (page && s.analytics) {
    score += 1;
    why.push('смотрит аналитику');
  }
  if (page && s.chat) {
    score += 1;
    why.push('живой чат');
  }
  if (s.fresh) {
    const age = (today.getTime() - Date.parse(`${s.fresh}T00:00:00Z`)) / DAY;
    if (age >= 0 && age <= 120) {
      score += 2;
      why.push(`сайт обновляли ${s.fresh}`);
    } else if (age >= 0 && age <= 365) {
      score += 1;
      why.push(`сайт обновляли ${s.fresh}`);
    }
  }
  return { score, why };
}

/** Pages that are not the business's own site: a directory, a social profile, a booking or portfolio host's page. */
const NOT_THEIR_SITE = /(?:^|\.)(?:thenearest\.org|yelp\.com|yellowpages\.com|mapquest\.com|foursquare\.com|tripadvisor\.com|facebook\.com|instagram\.com|linktr\.ee|google\.com|g\.page|booksy\.com|simplybook\.me|setmore\.com|vagaro\.com|fresha\.com|styleseat\.com|schedulicity\.com|glossgenius\.com|acuityscheduling\.com|as\.me|mindbodyonline\.com|janeapp\.com|zocdoc\.com|healthgrades\.com|toasttab\.com|opentable\.com|resy\.com|doordash\.com|grubhub\.com|ubereats\.com|etsy\.com|linkedin\.com|nextdoor\.com|manta\.com|bbb\.org|chamberofcommerce\.com)$/i;
/** A page inside a chain's site (one location of many): the owner is a head office, not the person who reads the letter. */
const CHAIN_PAGE = /\/(?:[a-z]+-)?(?:locations?|shops|stores|branches|clinics|offices|studios)\/[^/]+/i;

/**
 * The same by the business's name and city: «Tavish School Darrow» at tavishschool.com/darrow, an Atlanta venue at
 * …/atlanta — the place is not in the address of the site but in the page's, so this is one place of a bigger business.
 * A site of one place opens at its first page. `name` = the name with the city after it.
 */
function branchPage(host: string, path: string, name: string): boolean {
  const words = (name.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !/^(?:studio|salon|school|music|dental|shop|store|bakery|cafe|coffee|yoga|pilates|tattoo|fitness|florist|flowers|gallery|home|index|main)s?$/.test(w));
  const first = (path.split('/').filter(Boolean)[0] ?? '').toLowerCase();
  if (!first || /^(?:home|index|main|about|contact|en|us)\b/.test(first)) return false;
  const site = host.replace(/[^a-z0-9]/g, '');
  return words.some((w) => site.includes(w)) && words.some((w) => !site.includes(w) && first.split(/[^a-z]+/).includes(w));
}

/** Does this address open one place of a bigger business? `name` = the name, with the city after it when it is known. */
export function onePlaceOfMany(url: string, name: string): boolean {
  const u = new URL(url);
  return CHAIN_PAGE.test(u.pathname) || branchPage(u.hostname.replace(/^www\./, ''), u.pathname, name);
}

/**
 * Why a lead is not worth a letter even though it may be contacted (the held letters of the night: a directory
 * page, a chain's location page, a global brand's shop page, and a stack of «no online booking» letters to sites
 * nobody visits — 90 such letters, 0 replies). Null = write. `problems` are the site check's codes.
 */
export function whyNotWrite(url: string, problems: readonly string[], activity: number, language = 'en', name = ''): string | null {
  let host = '';
  let path = '';
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    host = u.hostname.replace(/^www\./, '');
    path = u.pathname;
  } catch {
    return null;
  }
  if (!host) return null;
  if (NOT_THEIR_SITE.test(host)) return `это не их сайт, а страница на ${host}`;
  if (/\/(?:organization|organizations|listing|listings|biz|directory|members?)\/[^/]+/i.test(path)) return `это страница в каталоге на ${host}, а не их сайт`;
  if (CHAIN_PAGE.test(path) || branchPage(host, path, name)) return 'страница одного филиала сети: письмо прочтёт не владелец';
  const real = problems.filter((p) => !['no_tel', 'dated', 'outdated_cms'].includes(p));
  // old software nobody sees: the only thing to say is «you can be hacked», and every such letter was taken off at review
  if (language === 'en' && !real.length && problems.includes('outdated_cms')) return 'на сайте только старое ПО, которого посетитель не видит: пугать взломом не пишем';
  // the 90 letters without a reply were American: the Polish queue keeps its own rules
  if (language === 'en' && real.length === 1 && real[0] === 'no_booking' && activity < 3) return 'только «нет онлайн-записи» у сайта без признаков жизни: такие письма не получили ни одного ответа';
  return null;
}

/** One line for the notes and the lead card; empty when nothing says the site is used. */
export function activityLine(s: SiteSignals | null | undefined, today = new Date()): string {
  const a = activityOf(s, today);
  if (!a.score) return s?.traffic === 'no' ? 'активность: у Google нет данных о посещениях (мало трафика)' : '';
  return `активность ${a.score}: ${a.why.join('; ')}${s?.traffic === 'no' ? '; у Google нет данных о посещениях' : ''}`;
}
