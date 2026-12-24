import { visibleText } from './visible-text';
import { THIN_WORDS, type SiteSignals } from './signals-shared';
import { partVersions } from '@shared/web-versions';

/**
 * Buying signals read from a company's own home page and robots.txt. The idea comes from Sellbird's
 * prospect signals: things a business shows about itself that say why it would buy *now*, found by plain reading, no
 * model and no cost. A company paying for Google or Meta ads whose site has no booking is the strongest letter there is;
 * a site AI assistants cannot read (no text without JavaScript, crawlers shut out, no schema) is the «AI visibility» offer.
 * Every signal is something the owner can check in ten seconds, like the rest of the site check.
 */
export type { SiteSignals } from './signals-shared';
export { THIN_WORDS, activityOf, activityLine, whyNotWrite } from './signals-shared';

const GOOGLE_ADS = /googleadservices\.com|gtag\(\s*['"]config['"]\s*,\s*['"]AW-\d|['"]AW-\d{6,}['"]|google_conversion_id/i;
const META_PIXEL = /connect\.facebook\.net\/[^"']*\/fbevents\.js|fbq\(\s*['"]init['"]/i;

/*
 * How much the business uses its site: a shop with a cart, online ordering of its own (not a marketplace link),
 * analytics, an e-mail capture, a live chat. Each is a script or a markup trace the platform leaves on every page.
 */
const STORES: [string, RegExp][] = [
  ['Shopify', /cdn\.shopify\.com|Shopify\.theme|\.myshopify\.com/],
  ['WooCommerce', /woocommerce|wc-ajax=|wc-cart/i],
  ['BigCommerce', /cdn\d*\.bigcommerce\.com|data-stencil|bigcommerce\.com\/s-/i],
  ['Squarespace Commerce', /sqs-add-to-cart|squarespace-commerce|Static\.SQUARESPACE_CONTEXT[^<]{0,4000}"commerce/i],
  ['Square Online', /square\.site\/|cdn\d*\.editmysite\.com[^"']*commerce|squareup\.com\/store/i],
  ['Ecwid', /app\.ecwid\.com|ecwid_product_browser/i],
  ['Wix Stores', /wixstores|wix-ecommerce|"ecom":\s*\{/i],
];
const ORDERING: [string, RegExp][] = [
  ['Toast', /toasttab\.com\/(?:online|order)/i],
  ['ChowNow', /chownow\.com/i],
  ['Square', /square\.site\/|squareup\.com\/(?:store|online-ordering)/i],
  ['Clover', /clover\.com\/online-ordering/i],
  ['Olo', /\.olo\.com|olo\.com\/menu/i],
  ['BentoBox', /getbento\.com|bentobox/i],
  ['Popmenu', /popmenu\.com|popmenucloud/i],
  ['Owner.com', /ordering\.owner\.com/i],
  ['Slice', /slicelife\.com/i],
];
const ANALYTICS = /googletagmanager\.com\/(?:gtag\/js|gtm\.js)|google-analytics\.com\/(?:analytics|ga)\.js|gtag\(\s*['"]config['"]\s*,\s*['"]G-|GTM-[A-Z0-9]{5,}|plausible\.io\/js|static\.hotjar\.com|clarity\.ms\/tag/i;
const NEWSLETTER = /klaviyo|list-manage\.com|chimpstatic\.com|omnisend|constantcontact|mc4wp|convertkit|sendinblue|brevo\.com|mailerlite|flodesk/i;
const CHAT = /embed\.tawk\.to|widget\.intercom\.io|code\.tidio\.co|cdn\.livechatinc\.com|client\.crisp\.chat|js\.driftt\.com|static\.zdassets\.com\/ekr|js\.hs-scripts\.com|podium\.com\/widget|birdeye[^"']*webchat/i;

/** The shop platform with a cart on this page, or null. */
export function storeOf(html: string): string | null {
  return STORES.find(([, re]) => re.test(html))?.[0] ?? null;
}

/** The online-ordering system the page links or embeds, or null (a DoorDash/Grubhub link is a marketplace, not theirs). */
export function orderingOf(html: string): string | null {
  return ORDERING.find(([, re]) => re.test(html))?.[0] ?? null;
}

/** The crawlers of the AI assistants and AI search, by their user-agent tokens. */
export const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'anthropic-ai', 'PerplexityBot', 'Google-Extended', 'CCBot', 'Applebot-Extended'] as const;

/** Platforms credit themselves too («Powered by Wix»): that is the builder, already known, not an agency. */
const PLATFORM = /^(?:word ?press|wix|squarespace|shopify|godaddy|webflow|joomla|weebly|jimdo|duda|blogger|wordpress\.com|site123|webnode|strikingly|hostinger|ionos|1&1|zyro|square|tilda|framer|hubspot|elementor|divi|astra|oceanwp|genesis|woocommerce)\b/i;
const CREDIT = /\b(?:web\s*site\s+(?:design(?:ed)?\s+)?by|site\s+(?:design(?:ed)?\s+)?by|design(?:ed)?\s+(?:and|&)\s+(?:developed|built)\s+by|designed\s+by|developed\s+by|website\s+made\s+by|made\s+by|built\s+by|strona\s+wykonana\s+przez|projekt\s+i\s+wykonanie:?|realizacja:|wykonanie:)\s*:?\s*([\p{Lu}\p{N}][\p{L}\p{N}&.'’ -]{1,40}?)(?=\s*(?:[|©·•,.]|\s{2}|$|\d{4}|all rights|wszelkie))/iu;

export function jsonLdTypes(html: string): string[] {
  const types = new Set<string>();
  const blocks = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    const t = o['@type'];
    if (typeof t === 'string') types.add(t);
    else if (Array.isArray(t)) t.filter((x): x is string => typeof x === 'string').forEach((x) => types.add(x));
    if (o['@graph']) walk(o['@graph']);
  };
  for (const b of blocks) {
    try {
      walk(JSON.parse(b[1]!.trim()));
    } catch {
      // a broken block says nothing reliable; the page checks of claude-seo report it as invalid
    }
  }
  return [...types].slice(0, 12);
}

/**
 * The AI crawlers robots.txt keeps out of the whole site. A bot is blocked when the group that applies to it (its own,
 * else `*`) has `Disallow: /` and no `Allow: /` (RFC 9309: the most specific group wins, groups are not merged).
 */
export function aiBlockedBy(robots: string | null): string[] {
  if (!robots) return [];
  const groups: { agents: string[]; rules: string[] }[] = [];
  let current: { agents: string[]; rules: string[] } | null = null;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'user-agent') {
      if (!current || current.rules.length) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
    } else if ((key === 'disallow' || key === 'allow') && current) current.rules.push(`${key}:${value}`);
  }
  const shutsAll = (rules: string[]) => rules.includes('disallow:/') && !rules.some((r) => r === 'allow:/');
  const star = groups.find((g) => g.agents.includes('*'));
  return AI_BOTS.filter((bot) => {
    const own = groups.find((g) => g.agents.includes(bot.toLowerCase()));
    const rules = (own ?? star)?.rules.map((r) => r.replace(/\s+/g, '')) ?? [];
    return shutsAll(rules);
  });
}

export function agencyCredit(html: string): string | null {
  // the credit lives at the bottom: read the last part of the page, where footers are
  const text = visibleText(html);
  const tail = text.slice(-1500);
  const m = tail.match(CREDIT);
  if (!m) return null;
  const name = m[1]!.trim().replace(/[\s.,-]+$/, '');
  if (!name || PLATFORM.test(name) || name.length < 2) return null;
  return name.slice(0, 40);
}

export function signalsOf(html: string, robots: string | null): SiteSignals {
  const text = visibleText(html);
  return {
    googleAds: GOOGLE_ADS.test(html),
    metaAds: META_PIXEL.test(html),
    schema: jsonLdTypes(html),
    aiBlocked: aiBlockedBy(robots),
    agency: agencyCredit(html),
    words: text ? text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length : 0,
    h1: /<h1\b[^>]*>[\s\S]*?\S[\s\S]*?<\/h1>/i.test(html.replace(/<h1\b[^>]*>\s*<\/h1>/gi, '')),
    outdated: partVersions(html)
      .filter((v) => v.outdated)
      .map((v) => `${v.part} ${v.version}`),
    store: storeOf(html),
    ordering: orderingOf(html),
    analytics: ANALYTICS.test(html),
    newsletter: NEWSLETTER.test(html),
    chat: CHAT.test(html),
  };
}

/** The newest <lastmod> date in a sitemap (or sitemap index), YYYY-MM-DD; null when there is none (a future date is ignored). */
export function sitemapFreshness(xml: string, today = new Date()): string | null {
  const limit = today.getTime() + 2 * 86_400_000;
  let best: string | null = null;
  for (const m of xml.matchAll(/<lastmod>\s*(\d{4}-\d{2}-\d{2})/gi)) {
    const d = m[1]!;
    const t = Date.parse(`${d}T00:00:00Z`);
    if (!Number.isFinite(t) || t > limit) continue;
    if (!best || d > best) best = d;
  }
  return best;
}

/** Products and the newest product date of a Shopify store, from its public /products.json. */
export function shopifyProducts(json: string): { products: number; fresh: string | null } | null {
  try {
    const items = (JSON.parse(json) as { products?: { updated_at?: string; published_at?: string }[] }).products;
    if (!Array.isArray(items)) return null;
    const dates = items.map((p) => (p.updated_at ?? p.published_at ?? '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    return { products: items.length, fresh: dates.sort().at(-1) ?? null };
  } catch {
    return null;
  }
}

/** One line for the lead's notes (the letter writers and the office read the notes). Empty when there is nothing to say. */
export function signalsLine(s: SiteSignals): string {
  const parts: string[] = [];
  if (s.googleAds && s.metaAds) parts.push('на сайте метки рекламы Google и Meta (идёт ли она сейчас, неизвестно)');
  else if (s.googleAds) parts.push('на сайте метка рекламы Google (AW-; идёт ли она сейчас, неизвестно)');
  else if (s.metaAds) parts.push('на сайте пиксель Meta (идёт ли реклама сейчас, неизвестно)');
  if (s.words < THIN_WORDS) parts.push(`без JavaScript на главной ${s.words} слов: ИИ-поиск видит почти пустую страницу`);
  if (s.aiBlocked.length) parts.push(`robots.txt закрывает ИИ-ботов (${s.aiBlocked.slice(0, 4).join(', ')})`);
  if (!s.schema.length) parts.push('нет разметки schema.org');
  else if (!s.schema.some((t) => /LocalBusiness|Organization|Store|Restaurant|Dentist|Physician|LegalService|HomeAndConstructionBusiness|AutomotiveBusiness|HealthAndBeautyBusiness|ProfessionalService|MedicalBusiness/i.test(t)))
    parts.push(`разметка без карточки бизнеса (${s.schema.slice(0, 3).join(', ')})`);
  if (!s.h1 && s.words >= THIN_WORDS) parts.push('нет главного заголовка H1');
  if (s.outdated?.length) parts.push(`устаревшее ПО с известными дырами: ${s.outdated.join(', ')} (повод для услуги «защита сайта»)`);
  if (s.agency) parts.push(`сайт делал: ${s.agency}`);
  return parts.length ? `сигналы: ${parts.join('; ')}` : '';
}
