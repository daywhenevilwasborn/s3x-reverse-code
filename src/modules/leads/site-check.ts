import http from 'node:http';
import https from 'node:https';

/**
 * What is wrong with a lead's website, found by reading it the way a visitor's browser would, and a sentence for the
 * letter that says so. Only things that can be shown are reported: a broken certificate, a site that does not load, Flash,
 * no phone layout, an old copyright year, no way to book or order.
 */
export type SiteProblem = 'cert' | 'no_https' | 'unreachable' | 'parked' | 'flash' | 'no_mobile' | 'legacy' | 'dated' | 'no_booking' | 'raw_code' | 'slow' | 'chain' | 'closed' | 'blocked' | 'no_tel';

export interface SiteReport {
  url: string;
  problems: SiteProblem[];
  builder: string | null;
  year: number | null;
  /** one clause that continues "I came across {name} and …"; empty when nothing worth saying was found */
  finding: string;
  /** what the check saw: where booking was found, or which pages it read before saying there is none */
  evidence?: string;
  /** Google PageSpeed on a phone, when it was measured (a separate, slower look: see LeadsService.speedBatch) */
  speed?: SiteSpeed;
  /** the country of the business as its own page says it (ISO code), with the proof; absent when the page does not say */
  country?: string;
  countryWhy?: string;
}

interface Fetched {
  html: string;
  finalUrl: string;
  status: number;
  certProblem: boolean;
  httpsFailed: boolean;
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36';
const CERT_CODES = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|EXPIRED|SSL/i;

function request(url: string, verify: boolean, hops = 0): Promise<{ html: string; finalUrl: string; status: number }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request(
      target,
      { method: 'GET', headers: { 'User-Agent': UA, Accept: 'text/html,*/*' }, timeout: 12000, ...(target.protocol === 'https:' ? { rejectUnauthorized: verify } : {}) },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && hops < 4) {
          res.resume();
          resolve(request(new URL(res.headers.location, target).toString(), verify, hops + 1));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          // builder pages (Wix) are 1–2 MB and put the «Order online» button far below the first 300 KB
          if (size <= 2_000_000) chunks.push(chunk);
        });
        res.on('end', () => resolve({ html: Buffer.concat(chunks).toString('utf8'), finalUrl: target.toString(), status }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

/** The address with and without "www": a site that works on one spelling is a working site (a finding must hold for visitors, not for one spelling). */
export const spellings = (host: string): string[] => (host.startsWith('www.') ? [host, host.slice(4)] : [host, `www.${host}`]);

async function fetchSite(host: string): Promise<Fetched | null> {
  const hosts = spellings(host);
  let broken: string | null = null;
  for (const h of hosts) {
    try {
      const ok = await request(`https://${h}/`, true);
      return { ...ok, certProblem: false, httpsFailed: false };
    } catch (error) {
      const code = String((error as NodeJS.ErrnoException).code ?? '') + String((error as Error).message ?? '');
      if (CERT_CODES.test(code) && broken === null) broken = h;
    }
  }
  // no spelling opens securely with a valid certificate: the certificate is the finding, if the page opens at all with it ignored
  if (broken !== null) {
    try {
      const readable = await request(`https://${broken}/`, false);
      return { ...readable, certProblem: true, httpsFailed: false };
    } catch {
      return { html: '', finalUrl: `https://${broken}/`, status: 0, certProblem: true, httpsFailed: false };
    }
  }
  for (const h of hosts) {
    try {
      const plain = await request(`http://${h}/`, true);
      return { ...plain, certProblem: false, httpsFailed: true };
    } catch {
      // try the other spelling
    }
  }
  return null;
}

const BUILDERS: [RegExp, string][] = [
  [/wixstatic|wix\.com|X-Wix/i, 'Wix'],
  [/godaddy|secureserver\.net|wsimg\.com/i, 'GoDaddy'],
  [/squarespace/i, 'Squarespace'],
  [/weebly/i, 'Weebly'],
  [/square\.site|squareup\.com/i, 'Square'],
];

const PLACEHOLDER_PAGE =
  /website expired|account has expired|connectyourdomain|lander_system|["'/]lander["']|defaultwebpage\.cgi|default web site page|account suspended|domain has expired|site not found|this site can.t be reached|coming soon\W+(?:we are|this site)|under construction/i;
const LEGACY_EDITOR = /<meta[^>]+name=["']generator["'][^>]+content=["'][^"']*(homestead|frontpage|netscape|dreamweaver|iweb|nvu|sitebuilder)/i;

/** What a visitor actually reads: no scripts, styles, comments or tags. */
export function visibleText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** booking / ordering services a link may lead to */
const BOOKING_HOSTS =
  /calendly|opentable|resy\.com|toasttab|squareup\.com\/appointments|square\.site|clover\.com|chownow|doordash|ubereats|grubhub|mindbodyonline|vagaro|booksy|fresha|zenoti|acuityscheduling|setmore|simplybook|schedulicity|schedulista|punchpass|walla\.app|hellowalla|marianatek|arketa|offeringstree|bsport|eversports|genbook|getsquire|thecut\.co|booker\.com|joinblvd|glossgenius|styleseat|wellnessliving|momence|fitssey|znanylekarz|docplanner|zocdoc|localmed|nexhealth|flexbook|carestack|modento|yapiapp|opencare|getweave|solutionreach|lighthouse360|patientpop|denticon|tock\.com|sevenrooms|pyszne|glovo|wolt|bolt\.eu|order\.online|shopify|etsy\.com|\/cart\b|\/checkout\b|\/shop\b|\/order\b|\/book(?:ing)?\b|\/reserv|\/appointment/i;
/** a button or link text that books, reserves, orders or sells */
const BOOKING_TEXT =
  /\b(?:book(?: now| online| a| an| your| appointment)|booking|schedule (?:an? |your )?(?:appointment|visit|consult)|schedule (?:now|online)|request an? appointment|(?:get an? |book an? )?free consult(?:ation)?|order (?:inquiry|request|form)|request an? consult(?:ation)?|make an? appointment|reserve|reservations?|order (?:online|now|ahead|pickup|delivery|here)|start (?:an? )?order|pre-?order|shop now|shop online|buy now|add to cart|gift cards?|umów(?: się| wizytę)?|zarezerwuj|rezerwacj|zamów|zapisz się|zapisy|kup teraz|sklep)\b/i;
const NOT_BOOKING = /polic(?:y|ies)|cancel|regulamin|privacy|faq/i;

/** Apps of a site builder that ARE the booking or the shop: their buttons are drawn by script, no link shows them. */
const BUILDER_APPS: [RegExp, string][] = [
  [/13d21c63-b5ec-5912-8397-c3a5ddb27a97/, 'Wix Bookings'],
  [/1380b703-ce81-ff05-f115-39571d94dfcd/, 'Wix Stores'],
  [/9a5d83fd-8570-482e-81ab-cfa88942ee60|restaurants-orders-(?:ooi|bob)|restaurants-menu-olo/, 'Wix Restaurants (заказ)'],
  // Duda puts the Ecwid script address on every site as a setting: only a script with a store number is a shop (Hair by Ada, 04.11)
  [/(?:app\.ecwid\.com|multiscreenstore\.com)\/script\.js\?\d+|ecwid-productBrowser/, 'магазин Ecwid'],
  [/static\.squarespace\.com\/[^"']*commerce|"isCommerceEnabled"\s*:\s*true|squarespace-commerce/, 'магазин Squarespace'],
  [/cdn\.shopify\.com|Shopify\.shop\s*=/, 'магазин Shopify'],
  [/squareup\.com\/online-store|square-marketplace|weebly-commerce|editmysite\.com\/[^"']*commerce/, 'магазин Square'],
  [/assets\.calendly\.com|calendly\.com\/assets\/external/, 'Calendly'],
  [/widgets\.mindbodyonline\.com|brandedweb\.mindbodyonline|healcode/, 'Mindbody'],
  [/momence\.com\/(?:plugin|embed|widget)|momence-plugin/, 'Momence'],
  [/vagaro\.com\/(?:resources|widget)|booksy\.com\/widget|widget\.fresha|setmore\.com\/webapp|embed\.acuityscheduling|squareup\.com\/appointments\/(?:buyer|widget)|joinblvd|glossgenius|zenoti\.com|phorest|timely(?:app)?\.com\/(?:book|widget)/, 'встроенная запись'],
  [/getbento\.com|popmenu|olo\.com\/|toasttab\.com\/(?:online|order)|chownow\.com\/(?:order|widget)|spoton\.com\/order|menufy|slicelife/, 'онлайн-заказ ресторана'],
];

/** An appointment or order request form: a date or time field, or fields that ask for the day of a visit or a pick-up. */
const REQUEST_FORM = /<input[^>]+type=["'](?:date|time|datetime-local)["']|(?:name|placeholder|aria-label|id)=["'][^"']*(?:appointment|preferred[ _-]?(?:date|time|day)|pick-?up[ _-]?(?:date|time)|desired[ _-]?date|date[ _-]?needed|event[ _-]?date|reservation)[^"']*["']/i;

const hostOf = (u: string, base?: string): string => {
  try {
    return new URL(u, base).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/**
 * What lets a visitor book, reserve, order or buy, said in a few words (for the review and the writer), or null.
 * `site` is the page's own address: a link to another host whose name says booking/ordering/portal counts too.
 */
export function bookingEvidence(html: string, site?: string): string | null {
  const own = site ? hostOf(site) : '';
  for (const m of html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const attrs = m[2] ?? '';
    const label = (visibleText(m[3] ?? '') + ' ' + (attrs.match(/aria-label=["']([^"']+)/i)?.[1] ?? '')).trim();
    const href = attrs.match(/href=["']([^"']+)/i)?.[1] ?? '';
    if (NOT_BOOKING.test(label) || NOT_BOOKING.test(href)) continue;
    // a printed form (PDF) is not ordering online (Blythe Bagels catering form, re-screen 04.11)
    if (/\.pdf(?:[?#]|$)/i.test(href)) continue;
    const say = () => `ссылка «${label.slice(0, 40) || '—'}»${href ? ` → ${href.slice(0, 90)}` : ''}`;
    if (BOOKING_TEXT.test(label) || /^\s*(?:shop|store|order|menu & order)\s*$/i.test(label) || /\b(?:view |my |shopping )?cart\b|\bour (?:shop|store)\b|\bshop (?:all|online|flowers|cakes|now)\b/i.test(label)) return say();
    if (href && (BOOKING_HOSTS.test(href) || /\/(?:cart|checkout|products?|collections|product-category)(?:[/?#]|$)/i.test(href))) return say();
    // a booking or ordering service we do not know by name: another host whose name says so (patientportal-cs5.carestack.com)
    const h = href && /^https?:/i.test(href) ? hostOf(href) : '';
    if (h && own && h !== own && !h.endsWith(`.${own}`) && /(?:^|[.-])(?:book(?:ing|ings)?|appointments?|schedul\w*|reserv\w*|orders?|ordering|online-?order\w*|patient-?portal\w*|portal|shop|store)(?:[.-])/i.test(h) && !/facebook|instagram|google|yelp|apple|amazon/i.test(h)) return say();
  }
  for (const [re, name] of BUILDER_APPS) if (re.test(html)) return `на странице ${name}`;
  const frame = /<iframe[^>]+src=["']([^"']*(?:calendly|opentable|resy|booksy|fresha|vagaro|mindbody|acuity|zocdoc|simplybook|setmore|tock|schedulista|genbook|squareup|square\.site|getsquire|momence|punchpass|walla|marianatek|arketa|healcode|carestack|nexhealth|localmed|modento|jotform|typeform|cognitoforms)[^"']*)/i.exec(html);
  if (frame) return `встроенная форма/запись ${frame[1]!.slice(0, 90)}`;
  if (REQUEST_FORM.test(html)) return 'форма заявки на запись или заказ (с датой/временем)';
  return null;
}

/** True when some link or button lets a visitor book, reserve, order or buy. */
export function hasBookingLink(html: string, site?: string): boolean {
  return bookingEvidence(html, site) !== null;
}

/** Inner pages worth a second look before saying «no booking»: their link says book, order, menu, services, contact… */
const SECOND_LOOK = /book|appoint|schedul|reserv|order|shop|store|menu|class|service|pric|rate|consult|cater|cake|contact|visit|new-?patient|request/i;

export function secondLookPages(html: string, base: string, max = 5): string[] {
  const own = hostOf(base);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = m[1]!.match(/href=["']([^"'#]+)/i)?.[1];
    if (!href || /^(?:mailto|tel|javascript):/i.test(href) || /\.(?:pdf|jpe?g|png|gif|webp|svg|mp4|zip)(?:\?|$)/i.test(href)) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (url.hostname.replace(/^www\./, '') !== own || url.pathname.length < 2) continue;
    const label = visibleText(m[2] ?? '');
    if (NOT_BOOKING.test(label) || NOT_BOOKING.test(url.pathname)) continue;
    if (!SECOND_LOOK.test(`${url.pathname} ${label}`)) continue;
    const key = url.origin + url.pathname.replace(/\/$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url.toString());
    if (out.length >= max) break;
  }
  return out;
}

/** Pure part: what the page itself says. */
export function analyzeHtml(html: string, nowYear: number, site?: string): { problems: SiteProblem[]; builder: string | null; year: number | null; evidence: string } {
  const problems: SiteProblem[] = [];
  const text = html.slice(0, 300_000);
  if (/\.swf\b|<embed[^>]+shockwave|<object[^>]+flash/i.test(text)) problems.push('flash');
  if (/domain (?:is )?for sale|this domain (?:may be|is) (?:for sale|parked)|buy this domain|parked free|sedoparking|hugedomains/i.test(text)) problems.push('parked');
  // expired / suspended / "connect your domain" / hosting placeholder: small pages only (a big site may merely mention such words)
  else if (text.length < 60_000 && PLACEHOLDER_PAGE.test(text)) problems.push('parked');
  // a hand-made page of the 90s: no viewport together with layout tables, <font> or <center>, or an old editor's signature
  if (!/<meta[^>]+name=["']viewport/i.test(text) && (/<font[\s>]|<center>|<table[^>]+(?:bgcolor|width=["']?\d{3,})/i.test(text) || LEGACY_EDITOR.test(text))) problems.push('legacy');
  const builder = BUILDERS.find(([re]) => re.test(text))?.[1] ?? null;
  // builders and script-built pages add the viewport themselves, so a missing tag proves nothing there
  if (text.length > 200 && !/<meta[^>]+name=["']viewport/i.test(text) && !builder && !/<script[^>]+type=["']module["']|__NEXT_DATA__|ng-version|data-reactroot/i.test(text)) {
    problems.push('no_mobile');
  }
  const years = [...text.matchAll(/(?:©|&copy;|&#169;|copyright)\s*(?:&nbsp;|\s)*(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)].map((m) => Number(m[1])).filter((y) => y > 1995 && y <= nowYear + 1);
  const year = years.length ? Math.max(...years) : null;
  if (year !== null && year <= nowYear - 7) problems.push('dated');
  const visible = visibleText(text);
  // a builder's "Launching Soon" page: big in bytes (GoDaddy's is 85 KB of scripts) but only a few words for a visitor (Pemberly Barbers, 04.11)
  if (!problems.includes('parked') && visible.length < 1500 && /launching soon|coming soon|under construction|site is being built|website is on its way/i.test(visible)) problems.push('parked');
  // code a visitor can see as text: a broken comment or template tag at the top of the page
  if (/(?:^|\s)!--\s|<!--|(?:^|\s)-->|\{\{\s*[\w.]+\s*\}\}|<\?php|\[\/?(?:vc_|et_pb_)/i.test(visible.slice(0, 4000))) problems.push('raw_code');
  // a phone number a visitor sees but cannot tap to call (no tel: link anywhere on the page)
  if (!/href=["']\s*tel:/i.test(text) && /(?:\(\d{3}\)\s?|\b\d{3}[-.\s])\d{3}[-.\s]\d{4}\b|\+48[\s-]?\d{3}[\s-]?\d{3}[\s-]?\d{3}\b/.test(visible)) problems.push('no_tel');
  if (/temporarily closed|permanently closed|closed permanently|we are (?:now )?closed for good|went underground|has closed its doors|zamknięte na stałe|lokal zamknięty/i.test(visible)) problems.push('closed');
  // a site that sells its own franchise is a chain: a letter to one studio goes to a head office's template site (Mila Stretch, 05.11)
  if (/href=["'][^"']*\/(?:[\w-]*-)?franchis\w*\/?["'#?]|>\s*(?:own a franchise|franchise opportunit\w*|franchising|become a franchisee)\s*</i.test(html)) problems.push('chain');
  const found = bookingEvidence(html.slice(0, 2_000_000), site);
  if (!problems.includes('parked') && visible.length > 300 && !found) problems.push('no_booking');
  return { problems, builder, year, evidence: found ? `запись/заказ: ${found}` : '' };
}

const US_STATES = 'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY';
// area codes of Canada (the rest of +1 is the USA and the Caribbean)
const CA_AREA = new Set('204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 387 403 416 418 428 431 437 438 450 468 474 506 514 519 548 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905'.split(' '));
const COUNTRY_NAMES: [RegExp, string][] = [
  [/^(?:us|usa|united states(?: of america)?)$/i, 'US'],
  [/^(?:ca|can|canada)$/i, 'CA'],
  [/^(?:gb|uk|united kingdom|great britain|england|scotland|wales)$/i, 'GB'],
  [/^(?:au|aus|australia)$/i, 'AU'],
  [/^(?:ie|irl|ireland)$/i, 'IE'],
  [/^(?:nz|new zealand)$/i, 'NZ'],
];

/**
 * Where the business on this page is: from the site's own address and phone, never from the name of a city (05.11: «East
 * Vancouver» looked Canadian, the address said Vancouver WA 98683, a suburb of Portland). The strongest proof wins: the
 * country in the page's structured address, then a national domain, then the street address (a state with a ZIP, a
 * province with a Canadian postcode, a British postcode) and the phone numbers. Null when the page does not say.
 */
export function siteCountry(html: string, url = ''): { country: string | null; why: string } {
  const ld = [...html.matchAll(/"addressCountry"\s*:\s*(?:\{[^}]*?"name"\s*:\s*)?"([^"]{2,40})"/gi)].map((m) => COUNTRY_NAMES.find(([re]) => re.test(m[1]!.trim()))?.[1]).filter(Boolean) as string[];
  if (ld.length) return { country: ld[0]!, why: `адрес в разметке сайта: ${ld[0]}` };
  let host = '';
  try {
    host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
  } catch {
    // no address: the text decides
  }
  const tld: [RegExp, string][] = [[/\.ca$/, 'CA'], [/\.(?:co\.)?uk$/, 'GB'], [/\.au$/, 'AU'], [/\.ie$/, 'IE'], [/\.nz$/, 'NZ']];
  const byTld = tld.find(([re]) => re.test(host))?.[1];
  if (byTld) return { country: byTld, why: `домен ${host}` };
  const visible = visibleText(html.slice(0, 600_000));
  const score: Record<string, number> = { US: 0, CA: 0, GB: 0, AU: 0 };
  const seen: string[] = [];
  const add = (c: string, n: number, what: string) => {
    score[c] = (score[c] ?? 0) + n;
    if (seen.length < 4) seen.push(what);
  };
  for (const m of visible.matchAll(new RegExp(`\\b(${US_STATES})\\.?,?\\s+(\\d{5})(?:-\\d{4})?\\b`, 'g'))) add('US', 3, `${m[1]} ${m[2]}`);
  for (const m of visible.matchAll(/\b(BC|AB|ON|QC|MB|SK|NS|NB|NL|PE|YT|NT|NU)\.?,?\s+([ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z])\s?(\d[ABCEGHJ-NPRSTV-Z]\d)\b/g)) add('CA', 3, `${m[1]} ${m[2]} ${m[3]}`);
  if (/\b(?:British Columbia|Ontario|Alberta|Qu[eé]bec|Manitoba|Saskatchewan|Nova Scotia|New Brunswick|Newfoundland)\b,?\s+(?:Canada|[A-Z]\d[A-Z])/.test(visible)) add('CA', 2, 'провинция Канады');
  if (/\b[A-Z]{1,2}\d[A-Z\d]?\s\d[ABD-HJLNP-UW-Z]{2}\b/.test(visible) && /\b(?:United Kingdom|UK|England|London|Scotland|Wales)\b/.test(visible)) add('GB', 3, 'британский индекс');
  if (/\b(?:NSW|VIC|QLD|TAS|ACT)\s+\d{4}\b/.test(visible)) add('AU', 3, 'австралийский индекс');
  const phones = new Set<string>();
  for (const m of `${visible} ${[...html.matchAll(/href=["']tel:([^"']+)["']/gi)].map((x) => x[1]).join(' ')}`.matchAll(/(?:\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-]?[2-9]\d{2}[\s.-]?\d{4}\b/g)) phones.add(m[1]!);
  for (const a of phones) {
    if (CA_AREA.has(a)) add('CA', 1, `телефон (${a})`);
    else add('US', 1, `телефон (${a})`);
  }
  if (/\+44\s?\d/.test(visible)) add('GB', 2, 'телефон +44');
  if (/\+61\s?\d/.test(visible)) add('AU', 2, 'телефон +61');
  const [best, n] = Object.entries(score).sort((a, b) => b[1] - a[1])[0]!;
  const second = Object.entries(score).filter(([c]) => c !== best).reduce((m, [, v]) => Math.max(m, v), 0);
  if (n >= 2 && n > second) return { country: best, why: seen.join(', ') };
  return { country: null, why: '' };
}

/** Google PageSpeed (mobile): the performance score 0–100 and when the main content appears, in seconds. */
export interface SiteSpeed {
  score: number;
  lcp: number;
}

/** Slow enough to be a reason on its own: a visitor on a phone waits and leaves, and the owner can check it on Google. */
export const isSlow = (s: SiteSpeed): boolean => s.score < 40 && s.lcp >= 5;

export function findingFor(problems: readonly SiteProblem[], builder: string | null, year: number | null, speed?: SiteSpeed): string {
  const has = (p: SiteProblem) => problems.includes(p);
  let main = '';
  if (has('closed') || has('blocked') || has('chain')) return '';
  if (has('cert')) main = 'noticed that your website shows a browser security warning (the HTTPS certificate does not match the domain or has expired), so some visitors may leave before they see anything.';
  else if (has('unreachable') || has('parked')) main = 'noticed that your website does not load right now, so people who search for you cannot find your hours, menu or location.';
  else if (has('raw_code')) main = 'noticed that a piece of website code shows up as plain text on your homepage, so the first thing visitors see looks broken.';
  else if (has('slow') && speed) main = `noticed that on a phone your website takes about ${speed.lcp.toFixed(1).replace(/\.0$/, '')} seconds to show its main content (Google PageSpeed gives it ${speed.score} out of 100), so many visitors leave before it loads.`;
  else if (has('flash')) main = 'noticed that your website is built on Flash, which modern browsers no longer show, so it appears blank.';
  else if (has('no_https')) main = 'noticed that your website opens without HTTPS, so browsers label it "Not secure".';
  else if (has('legacy')) main = 'noticed that your website looks like it was built many years ago and is not set up for phones (it does not fit a small screen), and most local customers look on their phone.';
  else if (has('no_mobile')) main = 'noticed that your website is not set up for phones (it does not fit a small screen), and most local customers look on their phone.';
  else if (has('dated')) main = `noticed that your website looks a few years old${year ? ` (© ${year}${builder ? `, built on ${builder}` : ''})` : ''}, so a fresher site could win you more customers.`;
  else if (has('no_booking')) main = 'could not find a way to book or order online on your website.';
  if (!main) return '';
  const extra =
    has('no_booking') && !main.includes('book or order') && !has('unreachable') && !has('parked') && !has('flash')
      ? ' I also could not find a way to book or order online.'
      : '';
  return main + extra;
}

export async function checkSite(rawUrl: string, nowYear = new Date().getFullYear()): Promise<SiteReport> {
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`).hostname;
  } catch {
    return { url: rawUrl, problems: ['unreachable'], builder: null, year: null, finding: '' };
  }
  const fetched = await fetchSite(host);
  if (!fetched) {
    const problems: SiteProblem[] = ['unreachable'];
    return { url: rawUrl, problems, builder: null, year: null, finding: findingFor(problems, null, null) };
  }
  // the server answered our check with an error page (403 from a firewall, 5xx): nothing on it says anything about the site
  if (fetched.status >= 400) return { url: rawUrl, problems: ['blocked'], builder: null, year: null, finding: '' };
  const page = analyzeHtml(fetched.html, nowYear, fetched.finalUrl);
  const problems: SiteProblem[] = [...page.problems];
  let evidence = page.evidence;
  // «no booking» is the finding the letters lean on most, and the home page often hides it (a «Book» page, a menu with an
  // order button, a consult form): read up to five inner pages before saying it (04.11: 5 of 8 practice drafts were wrong here)
  if (problems.includes('no_booking')) {
    const pages = secondLookPages(fetched.html, fetched.finalUrl);
    const looks = await Promise.all(
      pages.map(async (u) => {
        try {
          const r = await request(u, false);
          return r.status < 400 ? { u, ev: bookingEvidence(r.html, u) } : { u, ev: null };
        } catch {
          return { u, ev: null };
        }
      }),
    );
    const hit = looks.find((l) => l.ev);
    const path = (u: string) => new URL(u).pathname;
    if (hit) {
      problems.splice(problems.indexOf('no_booking'), 1);
      evidence = `запись/заказ на ${path(hit.u)}: ${hit.ev}`;
    } else evidence = `записи/заказа нет: смотрел главную${pages.length ? ` и ${pages.map(path).join(', ')}` : ''}`;
  }
  if (fetched.certProblem) problems.unshift('cert');
  if (fetched.httpsFailed) problems.unshift('no_https');
  const where = siteCountry(fetched.html, fetched.finalUrl);
  return {
    url: rawUrl,
    problems,
    builder: page.builder,
    year: page.year,
    finding: findingFor(problems, page.builder, page.year),
    evidence,
    ...(where.country ? { country: where.country, countryWhy: where.why } : {}),
  };
}
