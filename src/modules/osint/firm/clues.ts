import type { FirmWhy } from '../contract';
import { numbersIn } from '../dossier/page';
import { registrable } from '../dossier/recognise';

/** Something in an ad to look its firm up by. `sure` = it can be nobody else; otherwise the owner is asked first. */
export interface Clue {
  query: string;
  why: FirmWhy;
  sure: boolean;
}

/** Boards of jobs and orders: their own address says nothing of who placed the ad. */
const BOARDS = ['olx.pl', 'pracuj.pl', 'praca.pl', 'nofluffjobs.com', 'justjoin.it', 'rocketjobs.pl', 'theprotocol.it', 'bulldogjob.pl', 'gowork.pl', 'aplikuj.pl', 'infopraca.pl', 'jobicy.com', 'remoteok.com', 'weworkremotely.com', 'workingnomads.com', 'remotive.com', 'useme.com', 'oferteo.pl', 'fixly.pl', 'linkedin.com', 'indeed.com', 'glassdoor.com', 'allegrolokalnie.pl', 'freelancer.com', 'upwork.com', 'fiverr.com', 'reddit.com', 'erecruiter.pl', 'traffit.com', 'lever.co', 'greenhouse.io', 'ashbyhq.com', 'workable.com', 'teamtailor.com', 'funduszeeuropejskie.gov.pl'];
/** Services an ad names because the work is done in them, not because it is theirs. */
const TOOLS = ['google.com', 'youtube.com', 'youtu.be', 'vimeo.com', 'facebook.com', 'fb.com', 'instagram.com', 'tiktok.com', 'x.com', 'twitter.com', 'pinterest.com', 'pinterest.pl', 'whatsapp.com', 't.me', 'discord.gg', 'figma.com', 'canva.com', 'adobe.com', 'behance.net', 'dribbble.com', 'dropbox.com', 'wetransfer.com', 'icloud.com', 'notion.so', 'trello.com', 'slack.com', 'github.com', 'gitlab.com', 'wordpress.org', 'wordpress.com', 'wix.com', 'webflow.com', 'framer.com', 'shopify.com', 'prestashop.com', 'woocommerce.com', 'elementor.com', 'themeforest.net', 'envato.com', 'make.com', 'zapier.com', 'n8n.io', 'openai.com', 'chatgpt.com', 'claude.ai', 'anthropic.com', 'allegro.pl', 'amazon.com', 'amazon.pl', 'amazon.de', 'ebay.com', 'etsy.com', 'apple.com', 'microsoft.com', 'spotify.com', 'baselinker.com', 'base.com', 'apilo.com', 'bellamyco.pl', 'nazwa.pl', 'lh.pl', 'gov.pl', 'otomoto.pl', 'otodom.pl', 'zrzutka.pl', 'itch.io', 'chromeexperiments.com', 'cyberfolks.pl', 'ovh.pl', 'asp.net', 'schema.org', 'w3.org'];
const FREE_MAIL = /^(?:gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|proton|protonmail|wp|o2|onet|interia|poczta|op|tlen|gazeta|vp|gmx|mail|aol|yandex)\./;

const under = (host: string, list: readonly string[]): string => list.find((d) => host === d || host.endsWith(`.${d}`)) ?? '';
export const boardOf = (host: string): string => under(host, BOARDS);
/** An address that can be a firm's own: not a board's and not a service everybody uses. */
export const ownAddress = (host: string): boolean => !boardOf(host) && !under(host, TOOLS);

const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
/** Endings that are also ordinary words («projekt.co dalej») count only after «https://» or «www.». */
const ADDRESS = new RegExp(`(?<![\\w@.-])(?:(?:https?://(?:www\\.)?|www\\.)((?:${LABEL}\\.){1,4}[a-z]{2,12})|((?:${LABEL}\\.){1,4}(?:pl|com|eu|de|net|org|shop|store|cz|sk|app|dev|online)))(?![\\w-]|\\.[a-z])`, 'g');
const MAIL = /[\w.+-]{1,40}@((?:[a-z0-9-]{1,63}\.){1,4}[a-z]{2,12})\b/gi;
/** «a shop like birchallco.pl»: somebody else's site, shown as an example */
const EXAMPLE = /podobn|inspir|wz[oó]r|przyk[łl]ad|\bnp\b|\bjak na\b|w stylu|konkuren|similar|reference|example|\blike\b/i;
const EXAMPLE_NEAR = 70;

/** What the text of an ad says of its firm, the surest first. */
export function cluesOf(text: string): Clue[] {
  const { nip, krs, vat } = numbersIn(text);
  const numbers = [...krs.map((n) => `KRS ${n}`), ...nip.map((n) => `NIP ${n}`), ...vat];
  const out = new Map<string, Clue>();
  const add = (query: string, why: FirmWhy, sure: boolean) => {
    if (!out.has(query)) out.set(query, { query, why, sure });
  };
  // two firms named by number in one ad: a contractor and a client, and only the owner can tell which is which
  for (const n of numbers) add(n, 'number', nip.length < 2 && krs.length < 2);
  const mails = new Set([...text.matchAll(MAIL)].map((m) => m[1]!.toLowerCase()).filter((h) => !FREE_MAIL.test(h) && ownAddress(h)));
  for (const host of mails) add(host, 'mail', mails.size === 1);
  const sites = [...text.matchAll(ADDRESS)]
    .map((m) => ({ host: (m[1] ?? m[2]!).toLowerCase().replace(/^www\./, ''), shown: EXAMPLE.test(text.slice(Math.max(0, m.index - EXAMPLE_NEAR), m.index)) }))
    .filter((s) => ownAddress(s.host));
  const hosts = new Set(sites.map((s) => s.host));
  for (const s of sites) add(s.host, 'site', hosts.size === 1 && !s.shown);
  return [...out.values()].sort((a, b) => Number(b.sure) - Number(a.sure));
}

const FORM = /(?:^|[\s,])(?:sp\.?\s*z\s*o\.?\s*o|s\.\s?a|sp\.\s?[jkp]|s\.\s?c|p\.\s?s\.\s?a|gmbh|ltd|limited|llc|inc|corp|s\.?\s?r\.?\s?o|plc)\.?(?=$|[\s,)])/i;
const SHORT_FORM = /(?:^|\s)(?:AG|KG|UG|AB|BV|SA|SIA|UAB|OY|OÜ|SRL|SARL)(?=$|\s)/;
const TRADE = /(?:^|[\s.-])(?:studio|agencja|agency|media|group|grupa|biuro|sklep|hurtownia|fundacja|stowarzyszenie|software|marketing|advertising|design|firma|zakład|producent|serwis|solutions|technologies|systems?|consulting|logistics|transport|concept|company|labs|kancelaria|klinika|salon|szkoła|akademia|restauracja|hotel|invest)(?=$|[\s.,-])/i;
const NAMED_AS_SITE = /^[\w-]{3,}\.(?:pl|com|eu|de|net|shop|store)$/i;

/**
 * Whether a name is a firm's. A board where anybody writes («useme», «olx») shows nicknames and people's names too, and
 * people are not what this section looks for: what cannot be told is left alone.
 */
export function bearsFirm(name: string): boolean {
  const text = name.trim();
  return text.length > 3 && (FORM.test(text) || SHORT_FORM.test(text) || TRADE.test(text) || NAMED_AS_SITE.test(text));
}

const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/ł/g, 'l').replace(/[^a-z0-9]/g, '');

/** A firm's name without its legal form, in plain letters: whole, and its first telling word. */
function core(name: string): { whole: string; first: string } {
  const words = name.replace(FORM, ' ').replace(SHORT_FORM, ' ').split(/[\s,./&-]+/).map(plain).filter(Boolean);
  return { whole: words.join(''), first: words.find((w) => w.length > 3) ?? '' };
}

/** «Demo Labs» and «DEMO LABS SP. Z O.O.» are one name; a register also answers with firms once called so. */
export function namesake(a: string, b: string): 'same' | 'near' | '' {
  const [x, y] = [core(a), core(b)];
  if (x.whole !== '' && x.whole === y.whole) return 'same';
  return x.first !== '' && y.whole.includes(x.first) ? 'near' : '';
}

/** The addresses a firm of this name would take first: «demolabs.pl», «demo-labs.com». */
export function likelySites(name: string): string[] {
  const words = name.replace(FORM, ' ').replace(SHORT_FORM, ' ').split(/[\s,./&-]+/).map(plain).filter(Boolean);
  const labels = [...new Set([words.join(''), words.join('-')])].filter((l) => l.length > 3 && l.length < 40);
  const ends = /gmbh|\b(?:AG|KG|UG)\b/i.test(name) ? ['de', 'com'] : ['pl', 'com'];
  return labels.flatMap((l) => ends.map((end) => `${l}.${end}`));
}

/** Whether a site may belong to a firm of this name. Loose on purpose: the owner says yes or no to it afterwards. */
export function akin(host: string, name: string): boolean {
  const label = plain(registrable(host).root.split('.')[0] ?? '');
  const { whole, first } = core(name);
  return label.length > 3 && whole.length > 3 && (whole.includes(label) || label.includes(whole) || (first !== '' && label.startsWith(first)));
}
