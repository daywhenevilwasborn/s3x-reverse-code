import { NICHES, type FinderNiche } from './catalog';

/**
 * Florida's new companies, from the state's corporate data file (the Division of Corporations publishes a fixed-width
 * file of every filing; the layout is the state's «Corporate File Definitions», 1440 characters a record). A new company
 * is a fresh reason to write: it has no site yet, or a first one, and needs bookings and orders online.
 *
 * Most new filings are not that: holding and real-estate companies, investment vehicles, registrations with only a
 * registered agent's address or a post-office box. Only active Florida profit corporations and LLCs whose name says one
 * of the finder's niches go on; everything here is pure.
 */

/** [start (1-based), length] of the fields used, from the state's layout */
const F = {
  number: [1, 12],
  name: [13, 192],
  status: [205, 1],
  type: [206, 15],
  address1: [221, 42],
  address2: [263, 42],
  city: [305, 28],
  state: [333, 2],
  zip: [335, 10],
  fileDate: [473, 8],
  agentName: [545, 42],
  agentType: [587, 1],
  agentAddress: [588, 42],
  officer1Name: [674, 42],
} as const;

const field = (line: string, [start, len]: readonly [number, number]): string => line.slice(start - 1, start - 1 + len).trim();

export interface CorpRecord {
  number: string;
  name: string;
  /** A active, I inactive */
  status: string;
  /** DOMP Florida profit corporation, FLAL Florida LLC, … */
  type: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  /** YYYY-MM-DD, '' when unreadable */
  fileDate: string;
  agentName: string;
  /** P person, C company (a registered-agent service) */
  agentType: string;
  agentAddress: string;
  officer: string;
}

/** The state writes dates as MMDDYYYY; a YYYYMMDD one is read too. */
export function stateDate(raw: string): string {
  if (!/^\d{8}$/.test(raw)) return '';
  const ymd = Number(raw.slice(0, 4)) > 1900 ? [raw.slice(0, 4), raw.slice(4, 6), raw.slice(6, 8)] : [raw.slice(4, 8), raw.slice(0, 2), raw.slice(2, 4)];
  return ymd.join('-');
}

/** One record of the corporate data file; null for a line too short to be one. */
export function parseCorp(line: string): CorpRecord | null {
  if (line.length < 600) return null;
  const number = field(line, F.number);
  const name = field(line, F.name);
  if (!number || !name) return null;
  return {
    number,
    name,
    status: field(line, F.status),
    type: field(line, F.type),
    address: [field(line, F.address1), field(line, F.address2)].filter(Boolean).join(', '),
    city: field(line, F.city),
    state: field(line, F.state),
    zip: field(line, F.zip),
    fileDate: stateDate(field(line, F.fileDate)),
    agentName: field(line, F.agentName),
    agentType: field(line, F.agentType),
    agentAddress: field(line, F.agentAddress),
    officer: field(line, F.officer1Name),
  };
}

/** Words of a company name that mean it holds or invests, not serves customers. */
const NOT_A_SHOP =
  /\b(holdings?|propert(y|ies)|real estate|realty|invest(ments?|ors?|ing)?|capital|assets?|land|rentals?|acquisitions?|equit(y|ies)|trust|ventures?|enterprises?|management|partners|funding|financial|lending|mortgage|logistics|trucking|transport|freight|homes?|developments?|builders?|construction|consulting|solutions|global|international|services?)\b/i;
const PO_BOX = /\bP\.?\s?O\.?\s*BOX\b/i;
/** Florida profit corporations and Florida LLCs: the state's own new businesses */
const KINDS = new Set(['DOMP', 'FLAL']);

/** Words of a company name that say one of the finder's niches. */
const NICHE_WORDS: Record<string, RegExp> = {
  tattoo: /\btattoo/i,
  barber: /\bbarber/i,
  salon: /\b(hair salon|salon|stylist|hair studio)\b/i,
  cafe: /\b(cafe|café|coffee|espresso)\b/i,
  yoga: /\b(yoga|pilates)\b/i,
  photographer: /\bphotograph/i,
  dentist: /\b(dental|dentist|orthodont)/i,
  florist: /\b(florist|flowers?)\b/i,
  bakery: /\b(bakery|bakes?|pastr|cakes?)\b/i,
  auto: /\b(auto repair|auto service|collision|mechanic|tires?)\b/i,
  grooming: /\b(grooming|groomer|pet spa)\b/i,
  brewery: /\b(brewery|brewing)\b/i,
  law: /\b(law firm|law office|law group|attorney|legal)\b/i,
  beauty: /\b(beauty|nails?|lash(es)?|brows?|aesthetics?|med ?spa|skin ?care)\b/i,
  physio: /\b(physical therapy|physio|massage)\b/i,
  restaurant: /\b(restaurant|grill|eatery|bistro|taqueria|pizzeria|sushi)\b/i,
  accountant: /\b(accounting|bookkeeping|tax (services|prep))\b/i,
  vet: /\b(veterinary|animal hospital|vet clinic)\b/i,
  chiro: /\bchiropract/i,
  dance: /\bdance\b/i,
  martial: /\b(martial arts|karate|jiu[- ]?jitsu|bjj|taekwondo|mma|boxing)\b/i,
  music: /\b(music school|music academy|music lessons)\b/i,
  escape: /\bescape rooms?\b/i,
  optician: /\b(optical|optician|eyewear)\b/i,
  gallery: /\b(art gallery|gallery)\b/i,
};

export interface NewFirm {
  record: CorpRecord;
  niche: FinderNiche;
}

/** Why a record is not a lead, or null when it is one (with its niche). Pure. */
export function screenFirm(r: CorpRecord): { firm: NewFirm | null; why: string } {
  if (r.status !== 'A') return { firm: null, why: 'не активна' };
  if (!KINDS.has(r.type)) return { firm: null, why: `вид ${r.type || '—'}` };
  // the state's own daily files leave the state blank for a Florida address: the ZIP (32xxx–34xxx) says it then
  if (!(r.state === 'FL' || (r.state === '' && /^3[2-4]\d{3}/.test(r.zip)))) return { firm: null, why: 'адрес не во Флориде' };
  if (/^\d/.test(r.name)) return { firm: null, why: 'имя-адрес' };
  if (PO_BOX.test(r.address)) return { firm: null, why: 'абонентский ящик' };
  if (r.agentType === 'C' && r.address && r.address.toUpperCase().startsWith(r.agentAddress.toUpperCase()) && r.agentAddress) return { firm: null, why: 'только адрес агента' };
  const niche = NICHES.find((n) => NICHE_WORDS[n.id]?.test(r.name));
  // a niche word first: «Luxe Nails Services» is a nail studio, not a services company
  if (!niche) return { firm: null, why: NOT_A_SHOP.test(r.name) ? 'холдинг/инвестиции/услуги вообще' : 'имя не говорит о нише' };
  return { firm: { record: r, niche }, why: '' };
}

/** The company's name as people say it: no LLC / Inc, words capitalised. */
export function plainName(name: string): string {
  return name
    .replace(/[,.]?\s+(L\.?L\.?C\.?|INC\.?|INCORPORATED|CORP(ORATION)?\.?|CO\.?|P\.?A\.?|P\.?L\.?L\.?C\.?|LTD\.?)$/i, '')
    .trim()
    .toLowerCase()
    .replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

/** Domains a new company's site is likely on: its name run together, with and without the last word. Pure. */
export function domainGuesses(name: string): string[] {
  const words = plainName(name)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]/g, '')
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return [];
  const out = [words.join(''), words.join('-')];
  if (words.length >= 3) out.push(words.slice(0, -1).join(''));
  return [...new Set(out)].filter((w) => w.length >= 5 && w.length <= 40).map((w) => `${w}.com`);
}

/** A page is the company's own site: its name's main words and Florida (or its city) are on it. Pure. */
export function pageIsFirm(text: string, firm: Pick<CorpRecord, 'name' | 'city'>): boolean {
  const t = text.toLowerCase();
  if (/\b(domain (is )?for sale|buy this domain|parked free|this domain is parked)\b/.test(t)) return false;
  const words = plainName(firm.name)
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 4);
  const named = words.length > 0 && words.filter((w) => t.includes(w)).length >= Math.min(2, words.length);
  const here = /\bflorida\b|,\s*fl\b|\bfl\s+\d{5}\b/.test(t) || (firm.city.length > 2 && t.includes(firm.city.toLowerCase()));
  return named && here;
}
