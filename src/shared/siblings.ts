/**
 * Two leads can be two shops of ONE business (Inkwell Tattoo and Inkwell Tattoo South, Denver: one owner, one inbox
 * to read our offer twice). Writing to both looks like spam, so a letter goes to one of them and the other waits.
 *
 * The check is deliberately narrow, to never hide a real separate business: the same city, and a shared brand core of at
 * least 6 letters taken from the name or the site's domain, after the generic words of the niche and the place are dropped.
 */

/** words that say what or where the business is, not who it is */
const GENERIC = new Set([
  'the', 'and', 'co', 'company', 'llc', 'inc', 'ltd', 'studio', 'studios', 'shop', 'gallery', 'salon', 'spa', 'house', 'parlor',
  'tattoo', 'tattoos', 'ink', 'barber', 'barbers', 'barbershop', 'cafe', 'coffee', 'bakery', 'florist', 'flowers', 'yoga',
  'pilates', 'photo', 'photography', 'dental', 'dentistry', 'law', 'office', 'group', 'art', 'arts', 'beauty', 'hair', 'nails',
  'south', 'north', 'east', 'west', 'downtown', 'uptown', 'midtown', 'central', 'original', 'location', 'llp', 'pllc',
]);

const WORD = /[a-z0-9]+/g;

function words(text: string): string[] {
  return (text.toLowerCase().match(WORD) ?? []).filter((w) => !GENERIC.has(w));
}

/** the site's own domain without www and the zone: "https://www.inkwellsouth.com/x" → "inkwellsouth" */
export function domainRoot(url: string): string {
  const m = url.toLowerCase().match(/^(?:https?:\/\/)?(?:www\.)?([^/:?#]+)/);
  if (!m) return '';
  const host = m[1]!;
  // a page on a platform (instagram.com/x, facebook.com/x, wix sites) says nothing about the brand
  if (/(instagram|facebook|wixsite|squarespace|godaddysites|linktr|google|yelp)\./.test(host)) return '';
  return host.split('.').slice(0, -1).join('');
}

/** the brand core of a lead: its distinctive name words glued together, and its domain root with generic words cut out */
export function brandKeys(lead: { name: string; url: string }): string[] {
  const keys = new Set<string>();
  const name = words(lead.name).join('');
  if (name.length >= 6) keys.add(name);
  let root = domainRoot(lead.url);
  for (const g of GENERIC) if (g.length >= 3) root = root.split(g).join('');
  if (root.length >= 6) keys.add(root);
  return [...keys];
}

function sameCity(a: string, b: string): boolean {
  const n = (s: string): string => s.toLowerCase().split(',')[0]!.trim();
  return !!n(a) && n(a) === n(b);
}

/** does one key start the other (inkwell ⊂ inkwelltattoo after cutting): both at least 6 letters long */
function overlap(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 6 && long.startsWith(short);
}

export interface SiblingLead {
  id: number;
  name: string;
  url: string;
  city: string;
}

/** The first already-contacted lead that is the same business as `lead`, or null. */
export function siblingOf(lead: SiblingLead, contacted: readonly SiblingLead[]): SiblingLead | null {
  const mine = brandKeys(lead);
  if (!mine.length) return null;
  for (const other of contacted) {
    if (other.id === lead.id || !sameCity(lead.city, other.city)) continue;
    const theirs = brandKeys(other);
    if (mine.some((a) => theirs.some((b) => overlap(a, b)))) return other;
  }
  return null;
}
