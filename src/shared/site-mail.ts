/**
 * Which e-mail addresses a business's own site shows, and which of them to write to.
 *
 * Why this exists: two of nineteen letters hit dead addresses. Harborlight's home page showed only
 * webmaster@ (the 90s web designer's box) while its contact page listed info@ and sales@; Velvetloom's page showed a
 * dead info@ next to a live gmail, and the finder took the first one it met. Earlier, JSON-escaped text turned
 * «\ninfo@…» into «ninfo@…» (three bounces in November).
 */

const MAIL = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;

/** never the business: placeholders, builders, trackers, font licences, image names that look like addresses */
const JUNK =
  /(mystore|company\.com|yourdomain|domain\.com|youremail|sentry|wixpress|example|@domain|email@|your@|name@|user@|@2x|\.png|\.jpe?g|\.webp|\.svg|\.gif|godaddy|squarespace|wix\.com|schema\.org|cloudflare|booksy\.com|fonts?\b|latofonts|pixelspread|\.js$|\.css$)/i;

export const FREE_MAIL = [
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'ymail.com',
  'rocketmail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'comcast.net',
  'att.net',
  'sbcglobal.net',
  'verizon.net',
  'bellsouth.net',
  'cox.net',
  'earthlink.net',
  'charter.net',
  'wp.pl',
  'o2.pl',
  'onet.pl',
  'op.pl',
  'interia.pl',
  'poczta.onet.pl',
  'gazeta.pl',
  'tlen.pl',
  'vp.pl',
  'mail.ru',
  'yandex.ru',
  'gmx.de',
  'gmx.net',
  'web.de',
];

/** Reads what JavaScript, JSON and HTML hide an address behind: «\n», «\/», «@», «%40», «&#64;», «[at]». */
export function unescapeMail(s: string): string {
  return s
    .replace(/\\u0040|%40|&#0*64;|&#x0*40;|&commat;/gi, '@')
    .replace(/\\u002e|&#0*46;|&#x0*2e;/gi, '.')
    .replace(/\\[nrt]/g, ' ')
    .replace(/\\\//g, '/')
    .replace(/\s*[[(]\s*(?:at|@)\s*[\])]\s*/gi, '@')
    .replace(/\s*[[(]\s*(?:dot|\.)\s*[\])]\s*/gi, '.');
}

/** Every address a page shows (mailto links and plain text), lower-cased, junk dropped, in order of appearance. */
export function mailsOnPage(html: string): string[] {
  // styles, scripts and comments hold builder, tracker and font-licence addresses; structured data (ld+json) is kept,
  // it often holds the business's own address
  const visible = html
    .replace(/<style\b[\s\S]*?<\/style\b[^>]*>/gi, ' ')
    .replace(/<script\b(?![^>]*ld\+json)[\s\S]*?<\/script\b[^>]*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const text = unescapeMail(visible);
  const found: string[] = [];
  for (const m of text.matchAll(/mailto:([^"'?>\s<]+)/gi)) found.push(m[1]!);
  for (const m of text.replace(/<[^>]+>/g, ' ').matchAll(MAIL)) found.push(m[0]);
  const out: string[] = [];
  for (const raw of found) {
    let m = raw
      .trim()
      .toLowerCase()
      .replace(/^[.,;:]+|[.,;:]+$/g, '');
    try {
      m = decodeURIComponent(m);
    } catch {
      /* not URI-encoded */
    }
    if (!/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(m) || /\d+\.\d+\.\d+@|@\d/.test(m) || JUNK.test(m) || out.includes(m)) continue;
    out.push(m);
  }
  return out;
}

/** The site's own host without www, lower-cased; '' when the url does not parse. */
export function siteHost(url: string): string {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

/** An address that belongs to this site: its own domain (or a sub-domain), or a free mailbox a small business uses. */
export function ownMail(addr: string, siteUrl: string): boolean {
  const dom = addr.split('@')[1] ?? '';
  const host = siteHost(siteUrl);
  if (!host) return FREE_MAIL.includes(dom);
  const base = host.split('.').slice(-2).join('.');
  return FREE_MAIL.includes(dom) || dom === host || dom.endsWith(`.${base}`) || dom === base || host.endsWith(`.${dom}`);
}

/**
 * How likely a person at the business reads this box: 0 = a person or the business's own box (info@, hello@, a name, a
 * gmail), 1 = a shared desk (support@, admin@, billing@), 2 = technical (webmaster@, postmaster@, noreply@): on an old
 * site that is usually the web designer's box, long dead.
 */
export function mailTier(addr: string): 0 | 1 | 2 {
  const local = (addr.split('@')[0] ?? '').toLowerCase();
  if (
    /^(?:webmaster|webmistress|hostmaster|postmaster|abuse|no-?reply|do-?not-?reply|donotreply|mailer-daemon|root|wordpress|wp|dns|domains?|web|webadmin|site|website|privacy|legal|gdpr|dpo|security|unsubscribe|bounce[s]?)$/.test(
      local,
    )
  )
    return 2;
  if (/^(?:admin|administrator|support|help|billing|accounts?|accounting|invoices?|it|tech|marketing|media|press|jobs|careers|hr|newsletter)$/.test(local))
    return 1;
  return 0;
}

/** The site's addresses, best first: tier, then the site's own domain before a free mailbox, then the order on the page. */
export function rankMails(addrs: readonly string[], siteUrl: string): string[] {
  const host = siteHost(siteUrl);
  const own = (a: string) => (host && (a.endsWith(`@${host}`) || a.split('@')[1]!.endsWith(`.${host}`)) ? 0 : 1);
  return [...new Set(addrs.map((a) => a.toLowerCase()))]
    .filter((a) => ownMail(a, siteUrl))
    .map((a, i) => ({ a, i }))
    .sort((x, y) => mailTier(x.a) - mailTier(y.a) || own(x.a) - own(y.a) || x.i - y.i)
    .map((x) => x.a);
}

/** Links of the site to its contact / about pages (own host only), best first, at most `max`. */
export function contactPages(html: string, base: string, max = 2): string[] {
  const host = siteHost(base);
  const scored: { url: string; score: number }[] = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = m[1]!.match(/href\s*=\s*["']([^"'#]+)/i)?.[1];
    if (!href || /^(?:mailto|tel|javascript|sms):/i.test(href) || /\.(?:pdf|jpe?g|png|gif|webp|svg|zip|docx?)(?:\?|$)/i.test(href)) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || url.hostname.replace(/^www\./, '').toLowerCase() !== host) continue;
    const label = (m[2] ?? '').replace(/<[^>]+>/g, ' ').toLowerCase();
    const where = `${url.pathname.toLowerCase()} ${label}`;
    const score = /contact|kontakt|reach|get-in-touch|find-us|write-us|email-us/.test(where) ? 2 : /about|o-nas|location|visit|info/.test(where) ? 1 : 0;
    if (score === 0) continue;
    const clean = url.origin + url.pathname;
    if (clean.replace(/\/$/, '') === base.replace(/[?#].*$/, '').replace(/\/$/, '')) continue;
    if (!scored.some((s) => s.url === clean)) scored.push({ url: clean, score });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((s) => s.url);
}

/** The notes line that keeps the other addresses of the site (the next ones to try when the chosen one is dead). */
export const SPARE_PREFIX = 'адреса на сайте:';

export function spareLine(addrs: readonly string[]): string {
  return addrs.length ? `${SPARE_PREFIX} ${addrs.join('  ')}` : '';
}

/** The spare addresses kept in a lead's notes (the newest line wins); null when the site was never read for them. */
export function sparesOf(notes: string): string[] | null {
  const lines = notes.split('\n').filter((l) => l.startsWith(SPARE_PREFIX));
  if (lines.length === 0) return null;
  const last = lines[lines.length - 1]!.slice(SPARE_PREFIX.length);
  return [...last.matchAll(MAIL)].map((m) => m[0].toLowerCase());
}

/** The words of an auto-reply that say the address itself is dead («no longer valid», «not monitored»). */
export const DEAD_ADDRESS =
  /(?:no longer (?:valid|in use|active|used|monitored|being monitored|checked|in service|available|operational)|(?:is|are) not (?:being )?(?:monitored|checked|in use)|not (?:actively )?monitored|this (?:e-?mail )?(?:address|account|inbox|mailbox) (?:has been|was|is) (?:deactivated|disabled|discontinued|closed|retired|deleted|inactive)|(?:e-?mail )?address has changed|our (?:new )?e-?mail (?:address )?(?:is|has changed)|please (?:use|send (?:it|your (?:message|email)) to|contact us at|refer to) (?:our|the) (?:new|website|web site|contact)|adres (?:jest )?nieaktywny|adres nie jest (?:już )?(?:używany|aktywny|obsługiwany)|skrzynka (?:nie jest|jest) (?:już )?(?:nieaktywna|nieobsługiwana))/i;

/** Consumer boxes of an internet provider or Yahoo/AOL kind: no server answers whether the box exists, and an owner
 *  who left one on a site years ago has often lost it (Gmail is not here: those boxes live on). */
const STALE_PRONE = ['yahoo.com', 'ymail.com', 'rocketmail.com', 'aol.com', 'hotmail.com', 'msn.com', 'live.com', 'icloud.com', 'me.com', 'mac.com', 'comcast.net', 'att.net', 'sbcglobal.net', 'verizon.net', 'bellsouth.net', 'cox.net', 'earthlink.net', 'charter.net'];

/**
 * Why this address may well be dead before a letter goes, or null. Two letters bounced this way:
 * a Yahoo box on a site last touched in 2012 (Elm House, 17.12) and a box on a near-twin of the site's domain,
 * petracoffee.com for petrascoffee.com (15.12). `years` are the copyright years the site check wrote down.
 */
export function doubtfulMail(addr: string, siteUrl: string, years: readonly number[], nowYear: number): string | null {
  const dom = (addr.split('@')[1] ?? '').toLowerCase();
  const host = siteHost(siteUrl);
  if (!dom || !host) return null;
  if (!ownMail(addr, siteUrl)) return `адрес на чужом домене (${dom}, а сайт ${host}): опечатка или чужой ящик? глянь адрес на сайте`;
  const last = years.length ? Math.max(...years) : null;
  if (STALE_PRONE.includes(dom) && last !== null && nowYear - last >= 10)
    return `ящик ${dom} проверить нельзя, а сайт не трогали с ${last}: адрес мог давно умереть, глянь на сайте, нет ли другого`;
  return null;
}

/** The copyright years a site check wrote into the notes («© 2012»). */
export const copyrightYears = (notes: string): number[] => [...notes.matchAll(/©\s*(\d{4})/g)].map((m) => Number(m[1]));
