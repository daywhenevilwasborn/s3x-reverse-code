/**
 * Which Instagram / Facebook link on a business's site is the business's own. A page links to many accounts: the site
 * builder's, the theme author's, a web designer in the footer, a booking widget, "share" buttons. Taking the first
 * one gives the wrong account, so every candidate is compared with the business name and the site's domain, and
 * one that looks like neither is not taken at all (better no link than somebody else's).
 */

export type SocialKind = 'instagram' | 'facebook';

/** Accounts of platforms and tools that show up on customers' sites, never the business itself. */
const PLATFORM = new Set([
  'wix', 'wixcom', 'squarespace', 'godaddy', 'shopify', 'wordpress', 'wordpressdotcom', 'elementor', 'webflow', 'weebly',
  'jimdo', 'strikingly', 'duda', 'webnode', 'mailchimp', 'booksy', 'booksy.pl', 'booksy_pl', 'fresha', 'versum', 'calendly',
  'square', 'yelp', 'google', 'facebook', 'instagram', 'meta', 'zuck', 'tripadvisor', 'opentable', 'ubereats', 'doordash',
  'grubhub', 'pyszne', 'wolt', 'glovo', 'groupon', 'linktree', 'canva', 'envato', 'themeforest', 'yoast', 'hostinger',
  'booksybiz', 'booksy_poland', 'booksypolska', 'booksy_us', 'teepublic', 'redbubble', 'etsy', 'printful', 'vagaro', 'mindbody', 'glossgenius', 'squareup', 'toasttab',
]);

/** Path parts that are not an account: share buttons, plugins, posts, tracking. */
const NOT_ACCOUNT = /^(?:https?|www|o1|sharer(?:\.php)?|share(?:\.php)?|plugins|tr|dialog|login|watch|events|groups|hashtag|help|policies|privacy|legal|p|reel|reels|explore|accounts|about|tv|stories|direct|profile\.php)$/i;

const norm = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/[^a-z0-9]/g, '');

const STOP = new Set(['the', 'and', 'studio', 'salon', 'shop', 'cafe', 'bar', 'llc', 'inc', 'co', 'sp', 'zoo', 'bakery', 'restaurant', 'beauty', 'hair', 'nails']);

/** Words of the name long enough to mean something ("Merriam's Cake" → merriams, cake), plus the whole name glued. */
function nameParts(name: string): string[] {
  const words = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9ł]+/)
    .map(norm)
    .filter((w) => w.length >= 4 && !STOP.has(w));
  const whole = norm(name);
  return [...new Set([whole, ...words])].filter((w) => w.length >= 4);
}

/** How much the handle looks like the business: 2 = the name or the domain is in it, 1 = a word of the name, 0 = no. */
export function handleMatch(handle: string, ctx: { name: string; domain?: string }): number {
  const h = norm(handle);
  if (h.length < 3) return 0;
  const parts = nameParts(ctx.name);
  const dom = ctx.domain ? norm(ctx.domain.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/.*$/, '').replace(/\.[a-z.]+$/i, '')) : '';
  if ((parts[0] && parts[0].length >= 4 && (h.includes(parts[0]) || parts[0].includes(h))) || (dom.length >= 4 && (h.includes(dom) || dom.includes(h)))) return 2;
  return parts.slice(1).some((w) => h.includes(w)) ? 1 : 0;
}

/** Every account link of this kind in the HTML, in page order, without duplicates and without platform accounts. */
export function socialHandles(html: string, kind: SocialKind): string[] {
  const re = kind === 'instagram' ? /instagram\.com\/([A-Za-z0-9_.]{2,30})/gi : /(?:facebook|fb)\.(?:com|me)\/([A-Za-z0-9.\-_]{2,80})/gi;
  const out: string[] = [];
  for (const m of html.matchAll(re)) {
    const h = m[1]!.replace(/\.+$/, '');
    if (NOT_ACCOUNT.test(h) || PLATFORM.has(h.toLowerCase())) continue;
    if (!out.some((x) => x.toLowerCase() === h.toLowerCase())) out.push(h);
  }
  return out;
}

/**
 * The business's own account on the page: the one that looks most like its name or domain. Accounts that look like
 * neither are not taken as a contact; they come back in `unsure` so a person can check them (kept in the notes).
 */
export function pickSocial(html: string, kind: SocialKind, ctx: { name: string; domain?: string }): { handle: string; unsure: string[] } {
  let best = '';
  let score = 0;
  const unsure: string[] = [];
  for (const h of socialHandles(html, kind)) {
    const s = handleMatch(h, ctx);
    if (s === 0) unsure.push(h);
    else if (s > score) {
      best = h;
      score = s;
    }
  }
  return { handle: best, unsure: best ? [] : unsure.slice(0, 3) };
}

/**
 * The handle from a map tag or a sheet cell, written any way people write it: "@name", "name",
 * "instagram.com/name", "https://www.instagram.com/name/?hl=en". '' when it is not an account (a platform, a post).
 */
export function instagramHandle(value: string): string {
  const v = value.trim();
  const m = /instagram\.com\/([A-Za-z0-9_.]{1,30})/i.exec(v) ?? /^@?([A-Za-z0-9_.]{1,30})$/.exec(v);
  const h = (m?.[1] ?? '').replace(/\.+$/, '');
  if (h.length < 2 || NOT_ACCOUNT.test(h) || PLATFORM.has(h.toLowerCase())) return '';
  return h;
}
