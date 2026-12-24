import { charOf } from '@shared/text';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { privateAddress, publicLookup } from '@main/web/public-address';
import { signalsOf, type SiteSignals } from './signals';
import { visibleText } from './visible-text';
import { TooLongToRead, withinTime } from '@main/web/within-time';

/**
 * What is wrong with a lead's website, found by reading it the way a visitor's browser would, and a sentence for the
 * letter that says so. Only things that can be shown are reported: a broken certificate, a site that does not load, Flash,
 * no phone layout, an old copyright year, no way to book or order.
 */
export type SiteProblem = 'cert' | 'no_https' | 'unreachable' | 'parked' | 'flash' | 'no_mobile' | 'legacy' | 'dated' | 'no_booking' | 'raw_code' | 'slow' | 'chain' | 'closed' | 'blocked' | 'no_tel' | 'hijacked' | 'placeholder' | 'broken_media' | 'broken_links' | 'outdated_cms' | 'field_slow';

/** What a visitor sees, quoted, per problem: the letter quotes it, so the owner finds it in ten seconds. */
export type SiteSeen = Partial<Record<SiteProblem, string>>;

/** What exactly is wrong with a certificate: the letter names it as it is (a self-signed one was called «expired or for another domain»). */
export type CertKind = 'self_signed' | 'expired' | 'mismatch' | 'other';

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
  certKind?: CertKind;
  /**
   * Whether the page a visitor reads names the business (its distinctive words, not the domain). False = the address now
   * shows somebody else's site (a salon's domain had become a slot-casino page and still got a letter). Absent when
   * the name has no distinctive word or the page has too little text to tell.
   */
  nameSeen?: boolean;
  /** the business's site now lives at this address (moved.ts); the lead follows it, so the letter names the right one */
  movedTo?: string;
  /** the exact text, images or links behind a visible problem («"Your Custom Text Here"», «/gallery → 404») */
  seen?: SiteSeen;
  /** every broken image and link found in the page's code; which of them a visitor can see is settled by visitor-eyes.ts */
  broken?: { images: string[]; links: { label: string; url: string }[] };
  /** set when a real browser confirmed every problem of the report: the number of the rules it used (visitor-eyes.ts) */
  proof?: number;
  /** everything a visitor can read on the pages looked at, flat and in lower case: a letter may quote only from here */
  screen?: string;
  /** what the business says it is: the page's title and description */
  about?: string;
  /** buying signals of the home page and robots.txt (ads, AI readiness, who made the site): see signals.ts */
  signals?: SiteSignals;
}

interface Fetched {
  html: string;
  finalUrl: string;
  status: number;
  certProblem: boolean;
  certKind?: CertKind;
  httpsFailed: boolean;
}

export function certKindOf(code: string): CertKind {
  if (/SELF_SIGNED|self[- ]signed/i.test(code)) return 'self_signed';
  if (/EXPIRED|expired/i.test(code)) return 'expired';
  if (/ALTNAME|does not match/i.test(code)) return 'mismatch';
  return 'other';
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36';
/** Some sites serve phones another page (Weebly, «/mobile/»): whether there is a phone version is asked as a phone. */
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';
const CERT_CODES = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|EXPIRED|SSL/i;

/** Where a redirect points, or null when the Location header is not a usable http(s) address. */
export function nextUrl(location: string, base: URL): string | null {
  try {
    const u = new URL(location, base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** A private address written as a number skips the socket's own lookup (`publicLookup`), so it is looked at here. */
function literallyPrivate(target: URL): boolean {
  const literal = target.hostname.replace(/^\[|\]$/g, '');
  return isIP(literal) !== 0 && privateAddress(literal);
}

function request(url: string, verify: boolean, hops = 0, ua = UA): Promise<{ html: string; finalUrl: string; status: number }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    // a site may send its visitor to this computer or the router
    if (hops > 0 && literallyPrivate(target)) return reject(new Error('redirect into a private network'));
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request(
      target,
      { method: 'GET', headers: { 'User-Agent': ua, Accept: 'text/html,*/*' }, timeout: 12000, lookup: publicLookup, ...(target.protocol === 'https:' ? { rejectUnauthorized: verify } : {}) },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && hops < 4) {
          res.resume();
          // a server may send a broken Location (spaces, "http://", junk): a throw here would be uncaught and stop the whole app
          const next = nextUrl(res.headers.location, target);
          if (next) resolve(request(next, verify, hops + 1, ua));
          else reject(new Error(`bad redirect: ${res.headers.location.slice(0, 80)}`));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        const done = (): void => resolve({ html: Buffer.concat(chunks).toString('utf8'), finalUrl: target.toString(), status });
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          chunks.push(chunk);
          // builder pages (Wix) are 1–2 MB and put the «Order online» button far below the first 300 KB
          if (size < 2_000_000) return;
          done();
          req.destroy();
        });
        res.on('end', done);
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
  let kind: CertKind = 'other';
  for (const h of hosts) {
    try {
      const ok = await request(`https://${h}/`, true);
      return { ...ok, certProblem: false, httpsFailed: false };
    } catch (error) {
      const code = String((error as NodeJS.ErrnoException).code ?? '') + String((error as Error).message ?? '');
      if (CERT_CODES.test(code) && broken === null) {
        broken = h;
        kind = certKindOf(code);
      }
    }
  }
  // no spelling opens securely with a valid certificate: the certificate is the finding, if the page opens at all with it ignored
  if (broken !== null) {
    try {
      const readable = await request(`https://${broken}/`, false);
      return { ...readable, certProblem: true, certKind: kind, httpsFailed: false };
    } catch {
      return { html: '', finalUrl: `https://${broken}/`, status: 0, certProblem: true, certKind: kind, httpsFailed: false };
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
  [/multiscreensite\.com|dudaone|cdn-website\.com|dudamobile/i, 'Duda'],
  [/getbento\.com|bentobox/i, 'BentoBox'],
  [/popmenucloud|popmenu\.com/i, 'Popmenu'],
  [/jimdo(?:site|free|cdn)/i, 'Jimdo'],
  [/strikingly(?:cdn)?\.com/i, 'Strikingly'],
];

const PLACEHOLDER_PAGE =
  /website expired|account has expired|connectyourdomain|lander_system|["'/]lander["']|defaultwebpage\.cgi|default web site page|account suspended|domain has expired|site not found|this site can.t be reached|coming soon\W+(?:we are|this site)|under construction/i;
const SPAM_WORDS = /\b(?:slot gacor|situs slot|slot online|judi (?:online|slot|bola)|togel|rtp slot|rtp live|bocoran|link alternatif|casino online|online casino|sportsbook|poker online|bandar|viagra|cialis|payday loans?|essay writing service|escort service)\b/gi;
const LEGACY_EDITOR = /<meta[^>]+name=["']generator["'][^>]+content=["'][^"']*(homestead|frontpage|netscape|dreamweaver|iweb|nvu|sitebuilder)/i;

/** booking / ordering services a link may lead to */
const BOOKING_HOSTS =
  /calendly|opentable|resy\.com|toasttab|squareup\.com\/appointments|square\.site|clover\.com|chownow|doordash|ubereats|grubhub|mindbodyonline|vagaro|booksy|fresha|zenoti|acuityscheduling|setmore|simplybook|schedulicity|schedulista|punchpass|walla\.app|hellowalla|marianatek|arketa|offeringstree|bsport|eversports|genbook|getsquire|thecut\.co|booker\.com|joinblvd|glossgenius|styleseat|wellnessliving|momence|fitssey|znanylekarz|docplanner|zocdoc|localmed|nexhealth|flexbook|carestack|modento|yapiapp|opencare|getweave|solutionreach|lighthouse360|patientpop|denticon|tock\.com|sevenrooms|pyszne|glovo|wolt|bolt\.eu|order\.online|shopify|etsy\.com|\/cart\b|\/checkout\b|\/shop\b|\/order\b|\/book(?:ing)?\b|\/reserv|\/appointment/i;
/** a button or link text that books, reserves, orders or sells */
const BOOKING_TEXT =
  /\b(?:book(?: now| online| a| an| your| appointment)|booking|schedule (?:an? |your )?(?:appointment|visit|consult)|schedule (?:now|online)|request an? appointment|(?:get an? |book an? )?free consult(?:ation)?|order (?:inquiry|request|form)|request an? consult(?:ation)?|make an? appointment|reserve|reservations?|order (?:online|now|ahead|pickup|delivery|here)|start (?:an? )?order|pre-?order|shop now|shop online|buy now|add to cart|gift cards?|register (?:now|online|here|today|for)|enroll(?: now| online| here| today)?|sign up (?:now|online|here|for (?!(?:our |the )?(?:e-?mail|news|updates|texts|mailing)))|(?:free )?trial (?:class|lesson|session)|umów(?: się| wizytę)?|zarezerwuj|rezerwacj|zamów|zapisz się|zapisy|kup teraz|sklep)\b/i;
const SHOP_LABEL = /^\s*(?:shop|store|order|menu & order)\s*$|\b(?:view |my |shopping )?cart\b|\bour (?:shop|store)\b|\bshop (?:all|online|flowers|cakes|now)\b/i;
/** a form that asks for the visit, the order or the price: not a «Book now», but the owner would call it one */
const REQUEST_LABEL =
  /\b(?:tattoo|appointment|booking|class|lesson|service|session|cake|order|catering|quote|estimate|consult(?:ation)?|visit|event|rental) (?:request|inquiry|inquiries|form)s?\b|\brequest (?:a |an |your |our )?(?:\w+ )?(?:tattoo|appointment|booking|lesson|session|visit|service|quote|estimate|consult(?:ation)?|cake|order|tour|info(?:rmation)?)\b|\binquire\b|\bget (?:a |an |your )?(?:[a-z]+ ){0,2}(?:quote|estimate)\b|\b(?:appointments?|consultations?)\b/i;
/** clients who log in do something there online */
const ACCOUNT_LABEL = /^\s*(?:log ?in|sign ?in|my account|account)\s*$|\b(?:client|patient|member|customer|parent|student)s?['’]? (?:portal|log ?in|sign ?in|area|center)\b/i;
/**
 * The way in of a place that sells classes, passes or memberships: «REGISTER» at the top of a dance school's page was
 * read as nothing, and the school nearly got «I couldn't find a way to book». Read on the screen only: whatever these
 * words open, «there is no way to book» can no longer be said.
 */
const JOIN_LABEL =
  /^\s*(?:register|registration|sign.?up|enroll?ment|join|tickets?|memberships?|pricing (?:&|and) (?:passes|packages)|passes|packages)\s*$|\bregist(?:er|ration) (?:for|to|your|a|&|and)\b|\bregistration (?:is )?(?:now )?open\b|\b(?:your |the )?first (?:class|visit|lesson|session|month)\b|\bjoin (?:now|today|online|us|the (?:club|gym|team))\b|\bbecome a (?:member|student|client|patient)\b|\bget started\b|\bstart (?:your |a |my )?(?:free |\$?\d+ )?(?:trial|membership|today|now)\b|\bclaim (?:your|my|a|this)\b|\btry (?:us|it|a|your|one)? ?(?:free|first|class|for free)\b|\bfree (?:intro|class|week|pass|session|lesson|exam|assessment|trial)\b|\b(?:intro|new (?:client|student|member|patient)) (?:offer|special|class|deal|session|form)s?\b|\b(?:buy|purchase|get) (?:a |your |my )?(?:pass|passes|package|packages|membership|memberships|tickets?|classes)\b|\bdrop.?in\b/i;
const NOT_BOOKING = /polic(?:y|ies)|cancel|regulamin|privacy|faq/i;

/** Apps of a site builder that ARE the booking or the shop: their buttons are drawn by script, no link shows them. */
const BUILDER_APPS: [RegExp, string][] = [
  [/13d21c63-b5ec-5912-8397-c3a5ddb27a97/, 'Wix Bookings'],
  [/1380b703-ce81-ff05-f115-39571d94dfcd/, 'Wix Stores'],
  [/9a5d83fd-8570-482e-81ab-cfa88942ee60|restaurants-orders-(?:ooi|bob)|restaurants-menu-olo/, 'Wix Restaurants (заказ)'],
  // Duda puts the Ecwid script address on every site as a setting: only a script with a store number is a shop (Hair by Ada)
  [/(?:app\.ecwid\.com|multiscreenstore\.com)\/script\.js\?\d+|ecwid-productBrowser/, 'магазин Ecwid'],
  [/static\.squarespace\.com\/[^"']*commerce|"isCommerceEnabled"\s*:\s*true|squarespace-commerce/, 'магазин Squarespace'],
  [/cdn\.shopify\.com|Shopify\.shop\s*=/, 'магазин Shopify'],
  [/squareup\.com\/online-store|square-marketplace|weebly-commerce|editmysite\.com\/[^"']*commerce/, 'магазин Square'],
  [/assets\.calendly\.com|calendly\.com\/assets\/external/, 'Calendly'],
  [/widgets\.mindbodyonline\.com|brandedweb\.mindbodyonline|healcode/, 'Mindbody'],
  [/momence\.com\/(?:plugin|embed|widget)|momence-plugin/, 'Momence'],
  [/square\.site\/appointments|squareup\.com\/appointments/, 'запись Square'],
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
    // a printed form (PDF) is not ordering online (Blythe Bagels catering form, re-screen)
    if (/\.pdf(?:[?#]|$)/i.test(href)) continue;
    const say = () => `ссылка «${label.slice(0, 40) || '—'}»${href ? ` → ${href.slice(0, 90)}` : ''}`;
    if (BOOKING_TEXT.test(label) || SHOP_LABEL.test(label)) return say();
    if (href && (BOOKING_HOSTS.test(href) || /\/(?:cart|checkout|products?|collections|product-category)(?:[/?#]|$)/i.test(href))) return say();
    // a booking or ordering service we do not know by name: another host whose name says so (patientportal-cs5.carestack.com)
    const h = href && /^https?:/i.test(href) ? hostOf(href) : '';
    if (h && own && h !== own && !h.endsWith(`.${own}`) && /(?:^|[.-])(?:book(?:ing|ings)?|appointments?|schedul\w*|reserv\w*|orders?|ordering|online-?order\w*|patient-?portal\w*|portal|shop|store)(?:[.-])/i.test(h) && !/facebook|instagram|google|yelp|apple|amazon/i.test(h)) return say();
  }
  // builders (GoDaddy) keep an embedded widget as escaped HTML inside their settings: «&lt;script src=&#x27;…square.site/
  // appointments…» (Bellamy City Barber had Square booking and still got «no way to book»)
  const raw = /&lt;|&#x27;|&#39;|&quot;/.test(html) ? `${html}\n${decodeEntities(html)}` : html;
  for (const [re, name] of BUILDER_APPS) if (re.test(raw)) return `на странице ${name}`;
  const frame = /<(?:iframe|script)[^>]+src=["']([^"']*(?:calendly|opentable|resy|booksy|fresha|vagaro|mindbody|acuity|zocdoc|simplybook|setmore|tock|schedulista|genbook|squareup|square\.site|getsquire|momence|punchpass|walla|marianatek|arketa|healcode|carestack|nexhealth|localmed|modento|jotform|typeform|cognitoforms)[^"']*)/i.exec(raw);
  if (frame) return `встроенная форма/запись ${frame[1]!.slice(0, 90)}`;
  if (REQUEST_FORM.test(html)) return 'форма заявки на запись или заказ (с датой/временем)';
  return null;
}

/** A button or link of the drawn page whose words book, order or sell, or null (buttons drawn by script have no address). */
export function bookingLabel(labels: readonly string[]): string | null {
  const hit = labels.find((l) => !NOT_BOOKING.test(l) && (BOOKING_TEXT.test(l) || SHOP_LABEL.test(l) || REQUEST_LABEL.test(l) || ACCOUNT_LABEL.test(l) || JOIN_LABEL.test(l)));
  if (hit) return `кнопка «${hit.slice(0, 40)}»`;
  // goods with their prices to click on are a shop, whatever its buttons say (a bakery of «DAKOTA $ 8.50» tiles)
  const prices = labels.filter((l) => /(?:^|\s)(?:[$€£]\s?\d|\d[\d.,]*\s?zł)/.test(l)).length;
  return prices >= 3 ? `товары с ценами (${prices})` : null;
}

/** Words on the screen that say it can be done online, whatever the button is: enough not to claim the opposite. */
export function bookingWords(text: string): string | null {
  const m =
    /\b(?:book|order|schedule|reserve|register|enroll|sign up|shop|purchase|buy)(?:ing)? online\b|\bonline (?:booking|ordering|orders?|scheduling|appointments?|reservations?|registration|store|shop)\b|\b(?:order|booking|reservation|registration|appointment request) form\b|\brequest an? appointment\b|\breserve ?(?:a |your )?tables?\b|\badd to (?:cart|bag|basket)\b|\bfree delivery\b|\bcheckout\b|\bdownload (?:our|the) app\b|zapisy online|rezerwacj\w+ online|zamówienia online/i.exec(
      text,
    );
  return m ? `на экране написано «${m[0]}»` : null;
}

/** The few entities builders use to escape embedded HTML. */
export function decodeEntities(html: string): string {
  return html
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#x2F;|&#47;/g, '/')
    .replace(/&amp;/g, '&');
}

/** True when some link or button lets a visitor book, reserve, order or buy. */
export function hasBookingLink(html: string, site?: string): boolean {
  return bookingEvidence(html, site) !== null;
}

/** Inner pages worth a second look before saying «no booking»: their link says book, order, menu, services, contact… */
const SECOND_LOOK = /book|appoint|schedul|reserv|regist|enrol|join|member|trial|order|shop|store|menu|class|service|pric|rate|consult|cater|cake|contact|visit|new-?patient|request/i;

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

/**
 * Text a builder template leaves until the owner replaces it. A visitor who sees it sees it at once; the owner rarely
 * does. In the code alone it proves nothing: every Squarespace page carries «Your Custom Text Here» and «This block is
 * invalid» in blocks only its editor shows (13 of 14 such findings were that, 16.12), so visitor-eyes.ts asks the screen.
 */
const PLACEHOLDER_TEXT =
  /\b(?:lorem ipsum(?: dolor sit amet)?|dolor sit amet|consectetur adipiscing elit|aenean (?:eu leo|lacinia|commodo)[\w ]{0,20}|quisque iaculis[\w ]{0,20}|mauris euismod[\w ]{0,20}|your custom text here|this block is invalid|add your (?:own )?text here|insert (?:your )?text here|your (?:title|headline|text|tagline) (?:goes )?here|click (?:here )?to edit(?: text)?|write a (?:short )?description here|this is (?:a|your) (?:sample|paragraph|text box)[\w ]{0,20}|just another wordpress site|sample page|hello world!|edit this text|replace this text|tell (?:your )?visitors about yourself)\b/gi;

/** The quoted leftovers of a template on the page (up to three, as a visitor reads them), or null. */
export function placeholderQuotes(visible: string): string | null {
  const found = [...new Set([...visible.matchAll(PLACEHOLDER_TEXT)].map((m) => m[0].trim().replace(/\s+/g, ' ')))];
  // «Sample Page» or «Hello world!» alone may be a real title: only with another leftover, or a template sentence of its own
  const strong = found.filter((f) => !/^(?:sample page|hello world!)$/i.test(f));
  if (!strong.length) return null;
  return found.slice(0, 3).map((f) => `"${f.slice(0, 40)}"`).join(', ');
}

/** The code a visitor sees as text, quoted (one fragment). */
export function rawCodeQuote(visible: string): string | null {
  const m = /(?:<!--|(?:^|\s)!--\s|(?:^|\s)-->|\{\{\s*[\w.]+\s*\}\}|<\?php|\[\/?(?:vc_|et_pb_)[\w]*)[^]{0,50}/i.exec(visible.slice(0, 4000));
  return m ? `"${m[0].trim().replace(/\s+/g, ' ').slice(0, 60)}"` : null;
}

/**
 * Code among the words on the screen, quoted. Stricter than the look into the page's code: a lone «-->» at the end of a
 * line is an arrow somebody typed («Learn more -->»).
 */
export function rawCodeOnScreen(text: string): string | null {
  const m = /(?:<!--|^\s*!--\s|^\s*-->\s*$|\{\{\s*[\w.]+\s*\}\}|<\?php|\[\/?(?:vc_|et_pb_)[\w]*)[^\n]{0,50}/im.exec(text);
  return m ? `"${m[0].trim().replace(/\s+/g, ' ').slice(0, 60)}"` : null;
}

/** The newest year after a © sign or the word «copyright», or null. */
export function copyrightYear(text: string, nowYear: number): number | null {
  const years = [...text.matchAll(/(?:©|&copy;|&#169;|copyright)\s*(?:©|&copy;|&nbsp;|\s)*(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)].map((m) => Number(m[1])).filter((y) => y > 1995 && y <= nowYear + 1);
  return years.length ? Math.max(...years) : null;
}

/** The screen of a domain nobody built on, or whose hosting ran out: a few words that say so. */
export const parkedText = (text: string): boolean =>
  text.trim().length < 1500 &&
  /domain (?:name )?(?:is |may be )?(?:available |listed )?for sale|this domain (?:may be|is) (?:for sale|parked)|buy this domain|parked (?:free|domain)|(?:website|account|domain|hosting)[^\n]{0,30}(?:expired|suspended)|default web ?(?:site )?page|site not found|(?:coming|launching) soon|under construction|site is being built|website is on its way|future home of/i.test(text);

const CLOSED = /temporarily closed|permanently closed|closed permanently|we are (?:now )?closed for good|(?:closed|closing) (?:its|our) doors|no longer in business|\b(?:is|are|went|gone) (?:now )?out of business|zamknięte na stałe|lokal zamknięty/i;
/** «Maple Hall has closed», «We are no longer teaching classes.»: the end of the sentence, not «has closed its Sunday class» */
const CLOSED_LINE = /([^.!?\n]*)\b(?:(?:has|have) (?:now |officially |sadly |permanently )?closed(?: for good)?|(?:are|is) no longer (?:teaching|offering|holding) (?:any )?(?:classes|lessons))[ \t]*(?=[.!\n]|$)/gi;
/** what closes at a business that is open: «Registration for fall has closed.» */
const NOT_THE_DOORS = /regist|enrol|applicat|entr(?:y|ies)|sale|vot(?:e|ing)|contest|form|poll|window|order|auction|submission|waitlist|session|semester/i;

/** The page itself says the business is closed: one witness is enough not to write there. */
export const closedText = (text: string): boolean => CLOSED.test(text) || [...text.matchAll(CLOSED_LINE)].some((m) => !NOT_THE_DOORS.test(m[1] ?? ''));

const VIEWPORT = /<meta[^>]+name=["']?viewport/i;

/**
 * Whether a phone gets a page made for phones. Three held letters (16.12) told owners their site «doesn't fit a phone»
 * because the check read the page a computer gets; an iPhone got a proper phone version. No answer = false.
 */
export async function servesPhones(url: string, read: (url: string) => Promise<{ html: string; status: number }> = (u) => request(u, false, 0, PHONE_UA)): Promise<boolean> {
  // a server's cache may keep one copy for everybody (barrowstudio.com gave phones the computer's page and the
  // phone page by turns): the second question goes past the cache, and one phone page is enough not to write about it
  const fresh = new URL(url);
  fresh.searchParams.set('v', String(process.hrtime.bigint()));
  for (const u of [url, fresh.toString()]) {
    try {
      const r = await read(u);
      if (r.status < 400 && VIEWPORT.test(r.html)) return true;
    } catch {
      // the other address
    }
  }
  return false;
}

/** Pure part: what the page itself says. */
export function analyzeHtml(html: string, nowYear: number, site?: string): { problems: SiteProblem[]; builder: string | null; year: number | null; evidence: string; seen: SiteSeen } {
  const seen: SiteSeen = {};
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
  const year = copyrightYear(text, nowYear);
  if (year !== null && year <= nowYear - 7) problems.push('dated');
  const visible = visibleText(text);
  // a builder's "Launching Soon" page: big in bytes (GoDaddy's is 85 KB of scripts) but only a few words for a visitor (Pemberly Barbers)
  if (!problems.includes('parked') && visible.length < 1500 && /launching soon|coming soon|under construction|site is being built|website is on its way/i.test(visible)) problems.push('parked');
  // code a visitor can see as text: a broken comment or template tag at the top of the page
  if (/(?:^|\s)!--\s|<!--|(?:^|\s)-->|\{\{\s*[\w.]+\s*\}\}|<\?php|\[\/?(?:vc_|et_pb_)/i.test(visible.slice(0, 4000))) {
    problems.push('raw_code');
    const q = rawCodeQuote(visible);
    if (q) seen.raw_code = q;
  }
  const leftovers = !problems.includes('parked') ? placeholderQuotes(visible.slice(0, 60_000)) : null;
  if (leftovers) {
    problems.push('placeholder');
    seen.placeholder = leftovers;
  }
  // a phone number a visitor sees but cannot tap to call (no tel: link anywhere on the page)
  if (!/href=["']\s*tel:/i.test(text) && /(?:\(\d{3}\)\s?|\b\d{3}[-.\s])\d{3}[-.\s]\d{4}\b|\+48[\s-]?\d{3}[\s-]?\d{3}[\s-]?\d{3}\b/.test(visible)) problems.push('no_tel');
  // the domain now shows a spam site (gambling, pills, loans): it is not the business any more
  const title = (text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim();
  const spam = (s: string): number => s.match(SPAM_WORDS)?.length ?? 0;
  if (spam(title) > 0 || spam(visible.slice(0, 6000)) >= 2) problems.push('hijacked');
  if (closedText(visible) || /went underground/i.test(visible)) problems.push('closed');
  // a site that sells its own franchise is a chain: a letter to one studio goes to a head office's template site (Mila Stretch)
  if (/href=["'][^"']*\/(?:[\w-]*-)?franchis\w*\/?["'#?]|>\s*(?:own a franchise|franchise opportunit\w*|franchising|become a franchisee)\s*</i.test(html)) problems.push('chain');
  const found = bookingEvidence(html.slice(0, 2_000_000), site);
  if (!problems.includes('parked') && visible.length > 300 && !found) problems.push('no_booking');
  return { problems, builder, year, evidence: found ? `запись/заказ: ${found}` : '', seen };
}

/**
 * Images on the page a browser would try to show (no data: URIs, no tracking pixels), absolute, up to `max`. not
 * the ones in commented-out code (lumenry.com's old «logo.svg» was never on screen), and for a lazy loader the picture
 * it swaps in, not its placeholder (Slider Revolution's «dummy.png» answers 404 while every slide shows) — two letters
 * promised to fix an image no visitor could see.
 */
export function pageImages(html: string, base: string, max = 12): string[] {
  const out = new Set<string>();
  const live = html.replace(/<!--[\s\S]*?-->/g, ' ');
  for (const m of live.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const attr = (name: string): string => (new RegExp(`\\s${name}=["']([^"']+)["']`, 'i').exec(tag)?.[1] ?? '').trim();
    const src = attr('data-lazyload') || attr('data-lazy-src') || attr('data-src') || attr('data-original') || attr('src');
    if (!src || /^data:|^blob:|\{\{|\$\{/i.test(src) || /facebook\.com\/tr|google-analytics|doubleclick|pixel|spacer|blank\.gif|1x1/i.test(src)) continue;
    try {
      out.add(new URL(src, base).toString());
    } catch {
      continue;
    }
    if (out.size >= max) break;
  }
  return [...out];
}

/** Character codes (&#x73; &#115;) as the characters they stand for. */
function numericEntities(s: string): string {
  return s.replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n: string) => {
    return charOf(n[0] === 'x' || n[0] === 'X' ? parseInt(n.slice(1), 16) : parseInt(n, 10));
  });
}

/** Links of the site to its own pages that a visitor can click (menu, buttons), absolute, with their label, up to `max`. */
export function pageLinks(html: string, base: string, max = 15): { url: string; label: string }[] {
  const own = hostOf(base);
  const seenPaths = new Set<string>();
  const out: { url: string; label: string }[] = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    // a mail address hidden from spam bots as character codes (href="&#x6d;&#x61;…" = mailto:…) is no page: read the
    // codes first, or the «#» in them cut the address to «&» and the check reported «/&» as a dead link (rushtonplace.com)
    const rawHref = m[1]!.match(/href=["']([^"']+)/i)?.[1];
    const href = rawHref === undefined ? undefined : numericEntities(rawHref).split('#')[0];
    if (!href || /^(?:mailto|tel|javascript|sms):/i.test(href) || /\.(?:pdf|jpe?g|png|gif|webp|svg|mp4|zip|docx?)(?:\?|$)/i.test(href)) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || url.hostname.replace(/^www\./, '') !== own || url.pathname.length < 2) continue;
    if (/\/(?:wp-admin|wp-login|cart|checkout|account|login|cdn-cgi)\b/i.test(url.pathname)) continue;
    const key = url.pathname.replace(/\/$/, '');
    if (seenPaths.has(key)) continue;
    seenPaths.add(key);
    out.push({ url: url.origin + url.pathname, label: numericEntities(visibleText(m[2] ?? '')).slice(0, 30) });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * The HTTP status of an address without reading its body (GET: some servers answer HEAD wrongly); 0 = no answer. The
 * address stands in a stranger's page, so an «image» at the router or on this computer is not asked for at all; only a
 * page that itself lives here (`home`, a site on this computer) may point at its own server.
 */
function statusOf(url: string, home: string, hops = 0): Promise<number> {
  return new Promise((resolve) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      resolve(0);
      return;
    }
    if (literallyPrivate(target) && target.host !== home) {
      resolve(0);
      return;
    }
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request(target, { method: 'GET', headers: { 'User-Agent': UA, Accept: '*/*' }, timeout: 8000, lookup: publicLookup, ...(target.protocol === 'https:' ? { rejectUnauthorized: false } : {}) }, (res) => {
      const status = res.statusCode ?? 0;
      res.destroy();
      if (status >= 300 && status < 400 && res.headers.location && hops < 4) {
        const next = nextUrl(res.headers.location, target);
        resolve(next ? statusOf(next, home, hops + 1) : 0);
        return;
      }
      resolve(status);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(0));
    req.end();
  });
}

/** Only «not found» and «gone» count as broken: a timeout or a firewall's 403 proves nothing about what a visitor sees. */
const GONE = (status: number): boolean => status === 404 || status === 410;

/**
 * What a visitor clicks into and hits a wall: images that do not load (a broken-image box) and the site's own links
 * that lead to «Page not found». Each is looked at twice before it counts.
 */
export async function brokenParts(html: string, base: string, look: (url: string) => Promise<number> = (url) => statusOf(url, new URL(base).host)): Promise<NonNullable<SiteReport['broken']>> {
  const check = async (u: string): Promise<boolean> => GONE(await look(u)) && GONE(await look(u));
  const { imgs, links } = withinTime(() => ({ imgs: pageImages(html, base), links: pageLinks(html, base) }));
  const [imgHits, linkHits] = await Promise.all([Promise.all(imgs.map(check)), Promise.all(links.map((l) => check(l.url)))]);
  const name = (u: string): string => decodeURIComponent(new URL(u).pathname.split('/').filter(Boolean).pop() ?? u).slice(0, 40);
  return {
    images: imgs.filter((_, i) => imgHits[i]).map(name),
    links: links.filter((_, i) => linkHits[i]),
  };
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
 * Where the business on this page is: from the site's own address and phone, never from the name of a city («East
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

const CERT_FINDING: Record<CertKind, string> = {
  self_signed: 'noticed that your website uses a self-signed security certificate, so browsers show visitors a "Not secure" warning before the page opens, and many leave right there.',
  expired: 'noticed that the security certificate of your website has expired, so browsers warn visitors before the page opens, and many leave right there.',
  mismatch: 'noticed that the security certificate on your website is issued for a different address, so browsers warn visitors before the page opens, and many leave right there.',
  other: 'noticed that your website shows a browser security warning (a problem with its HTTPS certificate), so some visitors may leave before they see anything.',
};

export function findingFor(problems: readonly SiteProblem[], builder: string | null, year: number | null, speed?: SiteSpeed, certKind?: CertKind): string {
  const has = (p: SiteProblem) => problems.includes(p);
  let main = '';
  if (has('closed') || has('blocked') || has('chain') || has('hijacked')) return '';
  if (has('cert')) main = CERT_FINDING[certKind ?? 'other'];
  else if (has('unreachable') || has('parked')) main = 'noticed that your website does not load right now, so people who search for you cannot find your hours, menu or location.';
  else if (has('raw_code')) main = 'noticed that a piece of website code shows up as plain text on your homepage, so the first thing visitors see looks broken.';
  else if (has('placeholder')) main = 'noticed leftover template text on your homepage (the placeholder words a site builder puts in before the real text), so the page looks unfinished.';
  else if (has('broken_media')) main = 'noticed that some images on your homepage do not load, so visitors see empty boxes where your photos should be.';
  else if (has('broken_links')) main = 'noticed that some links on your website lead to a "Page not found" error, so visitors who click them hit a dead end.';
  else if (has('legacy')) main = 'noticed that your website looks like it was built many years ago and is not set up for phones (it does not fit a small screen), and most local customers look on their phone.';
  else if (has('no_mobile')) main = 'noticed that your website is not set up for phones (it does not fit a small screen), and most local customers look on their phone.';
  else if (has('slow') && speed) main = `noticed that on a phone your website takes about ${speed.lcp.toFixed(1).replace(/\.0$/, '')} seconds to show its main content (Google PageSpeed gives it ${speed.score} out of 100), so many visitors leave before it loads.`;
  else if (has('flash')) main = 'noticed that your website is built on Flash, which modern browsers no longer show, so it appears blank.';
  else if (has('no_https')) main = 'noticed that your website opens without HTTPS, so browsers label it "Not secure".';
  else if (has('outdated_cms')) main = 'noticed that your website runs an outdated version of its software with publicly known holes, the kind bots look for automatically.';
  else if (has('dated')) main = `noticed that your website looks a few years old${year ? ` (© ${year}${builder ? `, built on ${builder}` : ''})` : ''}, so a fresher site could win you more customers.`;
  else if (has('no_booking')) main = 'could not find a way to book or order online on your website.';
  if (!main) return '';
  const extra =
    has('no_booking') && !main.includes('book or order') && !has('unreachable') && !has('parked') && !has('flash')
      ? ' I also could not find a way to book or order online.'
      : '';
  return main + extra;
}

/** Words of a business name that a page about it would show: no legal forms, trades or filler («Bellamy City Barber LLC» → bellamy, city). */
const GENERIC_NAME = new Set(
  'the and of for a an llc inc co corp ltd company group studio studios salon salons suite suites shop shoppe store barber barbers barbershop cafe coffee bakery bagels bagel cakes cakery cakerie kitchen grill bar restaurant pizza pizzeria dental dentistry clinic center centre law office offices firm attorneys services service house home spa nails beauty hair fitness gym yoga florist flowers flower boutique market'.split(' '),
);
const fold = (s: string): string =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’'`]/g, '').replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, '');

export function nameTokens(name: string): string[] {
  return [...new Set(fold(name).replace(/ł/g, 'l').split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !GENERIC_NAME.has(w)))];
}

/** Does the visible page (title, description, text) name the business? undefined when it cannot be told. */
export function namesBusiness(html: string, name: string): boolean | undefined {
  const tokens = nameTokens(name);
  if (!tokens.length) return undefined;
  const meta = [...html.matchAll(/<meta[^>]+(?:name|property)=["'](?:description|og:title|og:site_name)["'][^>]+content=["']([^"']*)/gi)].map((m) => m[1]).join(' ');
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
  const text = visibleText(html.slice(0, 2_000_000));
  if (text.length < 200 && !title) return undefined;
  const page = fold(`${title} ${meta} ${text}`).replace(/ł/g, 'l');
  return tokens.some((t) => page.includes(t));
}

export async function checkSite(rawUrl: string, nowYear = new Date().getFullYear(), name?: string): Promise<SiteReport> {
  try {
    return await readSite(rawUrl, nowYear, name);
  } catch (error) {
    // a page that could not be taken apart says nothing about the site: no fault may be read out of it
    if (error instanceof TooLongToRead) return { url: rawUrl, problems: ['blocked'], builder: null, year: null, finding: '' };
    throw error;
  }
}

async function readSite(rawUrl: string, nowYear: number, name?: string): Promise<SiteReport> {
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`).hostname;
  } catch {
    return { url: rawUrl, problems: ['unreachable'], builder: null, year: null, finding: '' };
  }
  let fetched = await fetchSite(host);
  if (!fetched) {
    const problems: SiteProblem[] = ['unreachable'];
    return { url: rawUrl, problems, builder: null, year: null, finding: findingFor(problems, null, null) };
  }
  // (Norwood Cafe): with a broken certificate the https address of a shared host may show SOMEONE ELSE's site (an
  // «Online Radio» page) while http shows the business. Then the business's page is the http one, and the fault a visitor
  // meets is «https opens another site», not a certificate warning on their own page.
  let otherOnHttps = '';
  const names = (page: string, business: string): boolean | undefined => withinTime(() => namesBusiness(page, business));
  if (fetched.certProblem && name && names(fetched.html, name) === false) {
    for (const h of spellings(host)) {
      try {
        const plain = await request(`http://${h}/`, true);
        if (plain.status < 400 && names(plain.html, name) === true && !/^https:/i.test(plain.finalUrl)) {
          const title = visibleText(fetched.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').slice(0, 40);
          otherOnHttps = `https://${host} opens a different website${title ? ` ("${title}")` : ''}`;
          fetched = { ...plain, certProblem: false, httpsFailed: true };
          break;
        }
      } catch {
        // the other spelling
      }
    }
  }
  // the server answered our check with an error page (403 from a firewall, 5xx): nothing on it says anything about the site
  if (fetched.status >= 400) return { url: rawUrl, problems: ['blocked'], builder: null, year: null, finding: '' };
  const { html, finalUrl } = fetched;
  const page = withinTime(() => analyzeHtml(html, nowYear, finalUrl));
  const problems: SiteProblem[] = [...page.problems];
  let evidence = page.evidence;
  // «no booking» is the finding the letters lean on most, and the home page often hides it (a «Book» page, a menu with an
  // order button, a consult form): read up to five inner pages before saying it (5 of 8 practice drafts were wrong here)
  if (problems.includes('no_booking')) {
    const pages = withinTime(() => secondLookPages(html, finalUrl));
    const looks = await Promise.all(
      pages.map(async (u) => {
        try {
          const r = await request(u, false);
          return r.status < 400 ? { u, ev: withinTime(() => bookingEvidence(r.html, u)) } : { u, ev: null };
        } catch (error) {
          // it answered and was not read: «no way to book» may stand on it, so it is not said
          if (error instanceof TooLongToRead) throw error;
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
  if ((problems.includes('no_mobile') || problems.includes('legacy')) && (await servesPhones(fetched.finalUrl))) {
    for (const p of ['no_mobile', 'legacy'] as const) if (problems.includes(p)) problems.splice(problems.indexOf(p), 1);
  }
  if (fetched.certProblem) problems.unshift('cert');
  if (fetched.httpsFailed) problems.unshift('no_https');
  const seen: SiteSeen = { ...page.seen };
  if (otherOnHttps) seen.no_https = otherOnHttps;
  let broken: SiteReport['broken'];
  if (!problems.includes('parked')) {
    broken = await brokenParts(fetched.html, fetched.finalUrl);
    if (broken.images.length) {
      problems.push('broken_media');
      seen.broken_media = broken.images.slice(0, 3).join(', ');
    }
    if (broken.links.length) {
      problems.push('broken_links');
      seen.broken_links = broken.links.slice(0, 3).map((l) => `${l.label ? `«${l.label}» → ` : ''}${new URL(l.url).pathname}`).join(', ');
    }
  }
  const where = withinTime(() => siteCountry(html, finalUrl));
  const nameSeen = name ? names(html, name) : undefined;
  const robots = problems.includes('parked') ? null : await robotsOf(finalUrl);
  const signals = problems.includes('parked') ? undefined : withinTime(() => signalsOf(html, robots));
  // old software the page shows everyone (WordPress, jQuery, Bootstrap with known holes): the «site protection» fix
  if (signals?.outdated?.length) {
    problems.push('outdated_cms');
    seen.outdated_cms = signals.outdated.join(', ');
  }
  return {
    url: rawUrl,
    problems,
    builder: page.builder,
    year: page.year,
    finding: findingFor(problems, page.builder, page.year, undefined, fetched.certKind),
    evidence,
    ...(where.country ? { country: where.country, countryWhy: where.why } : {}),
    ...(fetched.certKind ? { certKind: fetched.certKind } : {}),
    ...(nameSeen !== undefined ? { nameSeen } : {}),
    ...(Object.keys(seen).length ? { seen } : {}),
    ...(broken && (broken.images.length || broken.links.length) ? { broken } : {}),
    ...(signals ? { signals } : {}),
  };
}

/** The site's robots.txt (null when there is none or it does not answer): one small request, errors ignored. */
async function robotsOf(pageUrl: string): Promise<string | null> {
  try {
    const r = await request(new URL('/robots.txt', pageUrl).toString(), false);
    return r.status < 400 && !/<html/i.test(r.html.slice(0, 500)) ? r.html.slice(0, 50_000) : null;
  } catch {
    return null;
  }
}

/**
 * Only the buying signals, for leads looked at before (the full check reads inner pages and every link; this reads
 * the home page and robots.txt). Null when the site does not answer.
 */
export async function readSignals(rawUrl: string): Promise<SiteSignals | null> {
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`).hostname;
  } catch {
    return null;
  }
  const fetched = await fetchSite(host);
  if (!fetched || fetched.status >= 400 || !fetched.html) return null;
  const robots = await robotsOf(fetched.finalUrl);
  try {
    return withinTime(() => signalsOf(fetched.html, robots));
  } catch (error) {
    if (error instanceof TooLongToRead) return null;
    throw error;
  }
}
