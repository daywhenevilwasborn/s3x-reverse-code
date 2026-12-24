import { withinTime } from '@main/web/within-time';
import { moveOf } from './moved';
import type { PageSight, SiteLook, SiteSight } from '@main/core/context';
import { compareVersions } from '@shared/web-versions';
import {
  bookingEvidence,
  bookingLabel,
  bookingWords,
  type CertKind,
  closedText,
  copyrightYear,
  findingFor,
  namesBusiness,
  parkedText,
  placeholderQuotes,
  rawCodeOnScreen,
  secondLookPages,
  type SiteProblem,
  type SiteReport,
  type SiteSeen,
  spellings,
} from './site-check';

/**
 * The site check reads the page's code, and code only raises a suspicion. A suspicion becomes a fault after a real
 * browser has shown it, on a computer and on a phone: on 16.12 seven letters of eleven stood on a fault no visitor could
 * see (template text in a closed tray, dead links of a switched-off menu, «no phone version» of a site that gives phones
 * their own page, a number that «can't be tapped» though every phone makes it a link).
 *
 * PROOF has a rule for every problem the check can name: a new problem without one does not compile. Reasons to keep
 * silent (a closed business, a chain, a hijacked address) need no proof: one witness is enough not to write.
 */

/** Raised whenever a rule here or in page-sight.ts changes: leads proved under an older number are looked at again. */
export const PROOF_VERSION = 6;

export interface Eyes {
  lookAtSite(url: string, look?: SiteLook): Promise<SiteSight>;
  opensPage(url: string): Promise<{ error: string | null; url: string }>;
}

interface Case {
  report: SiteReport;
  sight: SiteSight;
  /** both screens of the first page */
  screens: PageSight[];
  nowYear: number;
}

/** What is left of a suspicion: `said` is what the letter may quote; null = nobody can see it. */
type Proof = { said?: string } | null;

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();
const bare = (u: string): string => u.replace(/[?#].*$/, '').replace(/\/$/, '');
const samePage = (a: string, b: string): boolean => bare(a).replace(/^https?:\/\/(?:www\.)?/i, '').toLowerCase() === bare(b).replace(/^https?:\/\/(?:www\.)?/i, '').toLowerCase();
const YES: Proof = {};

/** A page laid out wider than this on a 390 px phone was made for a computer (no phone version: 980). */
const PHONE_WIDTH = 600;
/** letters smaller than this on a phone have to be zoomed into; a wide page of big type is not «a shrunken desktop page» */
const PHONE_LETTERS = 10;
/** A page with less text than this has not shown itself (a splash, a wall): what it lacks proves nothing. */
const ENOUGH_TEXT = 300;
const NOT_FOUND = /\b404\b|not (?:be )?found|no longer (?:exists?|available)|(?:does|do)(?:n['’]t| not) exist|can(?:['’]t|not) (?:be )?(?:find|found|seem to find)|couldn['’]t find|isn['’]t available|nothing (?:was )?found|page is missing|nie znaleziono|nie istnieje/i;
const GUARDED = /just a moment|attention required|access denied|verify(?:ing)? (?:that )?you are (?:a )?human|checking your browser|are you (?:a robot|human)|unusual traffic|(?:complete|solve) the captcha|request blocked|403 forbidden/i;

/** Links no customer follows: a letter about a dead «Privacy Policy» or «Employees» has nobody to feel sorry for. */
const FOR_NO_CUSTOMER = /privacy|terms|cookie|accessib|sitemap|disclaimer|legal|employee|staff.?login|wp-(?:admin|login)|webmail/i;
const brokenLinks = (r: SiteReport): { label: string; url: string }[] => (r.broken?.links ?? []).filter((l) => !FOR_NO_CUSTOMER.test(`${l.label} ${l.url}`)).slice(0, 3);

const phoneLayout = ({ sight }: Case): Proof => (sight.phone.width > PHONE_WIDTH && sight.phone.letters < PHONE_LETTERS ? YES : null);

const PROOF: Record<SiteProblem, (c: Case) => Proof> = {
  // the door: whether the address opens at all is asked before the page is looked at (knock)
  cert: () => YES,
  no_https: () => YES,
  unreachable: () => YES,
  // reasons to keep silent, never a claim
  closed: () => YES,
  chain: () => YES,
  hijacked: () => YES,
  blocked: () => YES,
  // Google measures it, twice: by the screening and again before the letter goes
  slow: () => YES,
  // Google's data of the real visitors: read again from Google before the letter goes
  field_slow: () => YES,

  parked: ({ screens }) => (screens.every((s) => parkedText(`${s.title}\n${s.text}`)) ? YES : null),
  // no browser plays Flash: the page has to be empty without it
  flash: ({ sight }) => (/<(?:embed|object)\b[^>]*(?:\.swf|shockwave)/i.test(sight.computer.html) && sight.computer.text.trim().length < ENOUGH_TEXT ? YES : null),
  no_mobile: phoneLayout,
  legacy: phoneLayout,
  dated: ({ screens, nowYear }) => {
    const year = copyrightYear(screens.map((s) => s.text).join('\n'), nowYear);
    return year !== null && year <= nowYear - 7 ? { said: `© ${year}` } : null;
  },
  // phones make a number on the page a link by themselves (Safari and Chrome both) unless the page forbids it
  no_tel: ({ sight }) => (sight.phone.phoneOff ? YES : null),
  raw_code: ({ screens }) => {
    const said = screens.map((s) => rawCodeOnScreen(s.text)).find(Boolean);
    return said ? { said } : null;
  },
  placeholder: ({ screens }) => {
    const said = screens.map((s) => placeholderQuotes(s.text.replace(/\s+/g, ' '))).find(Boolean);
    return said ? { said } : null;
  },
  broken_media: ({ report, screens }) => {
    const gaps = screens.flatMap((s) => s.brokenImages);
    const left = (report.broken?.images ?? []).filter((n) => gaps.some((g) => g.startsWith(n)));
    return left.length ? { said: left.slice(0, 3).join(', ') } : null;
  },
  // a link a visitor can reach, opened: it must end on a page that says so itself
  broken_links: ({ report, sight, screens }) => {
    const left = brokenLinks(report).filter((l) => {
      if (!screens.some((s) => s.links.some((x) => x.url && samePage(x.url, l.url)))) return false;
      const page = sight.inner.find((p) => samePage(p.asked, l.url));
      if (!page) return false;
      if (page.error) return page.error === 'ERR_HTTP_RESPONSE_CODE_FAILURE';
      return (page.status === 404 || page.status === 410) && NOT_FOUND.test(`${page.title}\n${page.text.slice(0, 4000)}`);
    });
    // the name of the link as it stands on the screen; a picture link has none, whatever its code calls it
    const nameOf = (l: { label: string; url: string }): string => {
      const names = [...screens.flatMap((s) => s.links.filter((x) => x.url && samePage(x.url, l.url)).map((x) => x.label)), l.label];
      return names.find((n) => n.trim().length > 1 && n.length <= 40 && screens.some((s) => flat(s.text).includes(flat(n)))) ?? '';
    };
    const said = left.map((l) => ({ name: nameOf(l).replace(/[«»"“”]/g, '').trim(), path: new URL(l.url).pathname }));
    return said.length ? { said: said.map((l) => `${l.name ? `«${l.name}» → ` : ''}${l.path}`).join(', ') } : null;
  },
  no_booking: (c) => (c.sight.computer.text.trim().length >= ENOUGH_TEXT && !bookingSeen(c.sight) ? YES : null),
  outdated_cms: ({ report, sight }) => {
    const left = (report.signals?.outdated ?? []).flatMap((x) => {
      const [part, version] = x.split(' ');
      if (part === 'WordPress') return [x];
      // «1.12.4-wp» is WordPress's own patched copy; a file name of a version that is not running is no hole
      const runs = part === 'jQuery' ? sight.computer.jquery : sight.computer.bootstrap;
      return runs && /^\d+(?:\.\d+)+$/.test(runs) && compareVersions(runs, version ?? '0') <= 0 ? [`${part} ${runs}`] : [];
    });
    return left.length ? { said: left.join(', ') } : null;
  },
};

/** A page whose very address signs one up, whatever its link says («GET 50% OFF YOUR FIRST CLASS» → /sign-up). */
const WAY_IN = /^https?:\/\/[^/]+\/(?:[\w-]+\/)*(?:sign-?up|register|registration|enroll(?:ment)?|join(?:-now|-us)?|free-trial|trial(?:-class)?)(?:[/?#.]|$)/i;

const MAIN_SITE = /\b(?:main|official|primary|new|current) (?:web ?)?site\b/i;

/**
 * A button that sends visitors to the business's real site («View main website»): this address is their second one, and
 * what it lacks is most likely there. The button of houseofhands had no address at all, only a script, so its words count.
 */
export function mainSiteElsewhere(sight: SiteSight): string | null {
  const site = (url: string): string => hostOf(url).replace(/^www\./i, '');
  const here = site(sight.computer.url);
  const at = [sight.computer, sight.phone].flatMap((p) => p.links).find((l) => l.label.length <= 60 && MAIN_SITE.test(l.label) && !(/^https?:/i.test(l.url) && site(l.url) === here));
  return at ? `основной сайт у них другой: кнопка «${at.label}»` : null;
}

/** «Change your location», «Find a studio near you», «Franchising»: one place of many, its site is a head office's. */
const MANY_PLACES = /\b(?:change|switch) (?:your |my )?(?:location|studio|store|clinic|gym|school|club|city)\b|\bfind (?:a|your|my)(?: nearest| local)? (?:location|studio|store|clinic|gym|school|club)\b|\b(?:studio|store|location|clinic|gym) (?:finder|locator)\b|\bfranchis(?:e|es|ing)\b/i;

function chainSeen(sight: SiteSight, lead: string): string | null {
  // the lead's own address is an inner page and the site lists its places: this page is one of them
  const inner = /^(?:https?:\/\/)?[^/?#]+\/[\w-]{3,}/i.test(lead);
  const at = sight.computer.links.find((l) => l.label.length <= 40 && (MANY_PLACES.test(l.label) || (inner && /^(?:our |all |view (?:all )?)?(?:locations|studios|schools|clinics|stores)$/i.test(l.label.trim()))));
  return at ? `похоже на сеть: «${at.label}»` : null;
}

const NUMBERED = /^\/\d{3,6}-[\w-]+\.html$/;

/**
 * The address shows a business's name and works for somebody else: a yoga studio of Los Angeles in Bulgarian, a cafe
 * whose code carries dozens of links to radio pages that no visitor sees, a studio turned into a magazine about yoga.
 * Nobody there waits for our letter.
 */
function takenOver({ computer }: SiteSight, read: string): string | null {
  const letters = computer.text.match(/\p{L}/gu)?.length ?? 0;
  const cyrillic = computer.text.match(/\p{Script=Cyrillic}/gu)?.length ?? 0;
  if (letters > 100 && cyrillic / letters > 0.4) return 'сайт на кириллице: адрес, похоже, уже у других';
  const magazine = computer.links.find((l) => /^(?:editorial (?:policy|guidelines|team)|write for us|guest posts?|affiliate disclosure|advertise(?: with us)?)$/i.test(l.label.trim()));
  if (magazine) return `по адресу теперь журнал, а не бизнес: «${magazine.label}»`;
  const path = (u: string): string => {
    try {
      const x = new URL(u, computer.url);
      return x.hostname === new URL(computer.url).hostname ? x.pathname : '';
    } catch {
      return '';
    }
  };
  const inCode = new Set([...computer.html.matchAll(/<a\b[^>]*\bhref=["']([^"']+)/gi)].map((m) => path(m[1]!)).filter((p) => NUMBERED.test(p)));
  const onScreen = computer.links.some((l) => NUMBERED.test(path(l.url)));
  // a broken-into site shows such links to robots alone: our reader walked into them, the browser never got them
  const toRobots = read.match(/\/\d{3,6}-[\w-]+\.html/g) ?? [];
  if (toRobots.length >= 3 && !onScreen) return `роботам сайт показывает чужие страницы (${toRobots[0]})`;
  return inCode.size >= 5 && !onScreen ? `в коде спрятаны ${inCode.size} чужих ссылок (${[...inCode][0]})` : null;
}

/** What the drawn pages let a visitor book, order or buy with: links, buttons drawn by script, widgets. */
export function bookingSeen(sight: SiteSight): string | null {
  const elsewhere = mainSiteElsewhere(sight);
  if (elsewhere) return elsewhere;
  for (const p of [sight.computer, sight.phone, ...sight.inner]) {
    if (p.error) continue;
    const door = p.links.find((l) => WAY_IN.test(l.url));
    const found = (door && `страница «${door.label.slice(0, 40) || new URL(door.url).pathname}»`) ?? bookingEvidence(p.html, p.url) ?? bookingLabel(p.links.map((l) => l.label)) ?? bookingWords(p.text);
    if (found) return found;
  }
  return null;
}

const DOOR: readonly SiteProblem[] = ['cert', 'no_https', 'unreachable'];
const ASK_NOTHING: readonly SiteProblem[] = ['slow', 'closed', 'chain', 'hijacked', 'blocked'];

export const needsEyes = (report: SiteReport): boolean => report.problems.some((p) => !ASK_NOTHING.includes(p));

const certKind = (error: string, report: SiteReport): CertKind =>
  /DATE_INVALID/.test(error) ? 'expired' : /COMMON_NAME_INVALID/.test(error) ? 'mismatch' : report.certKind === 'self_signed' ? 'self_signed' : 'other';

interface Door {
  problems: SiteProblem[];
  /** the address that opens, null when none does */
  address: string | null;
  kind?: CertKind;
  why: string;
}

/** Knocks at every spelling of the address the way a browser does. */
async function knock(host: string, report: SiteReport, eyes: Eyes): Promise<Door> {
  const errors: string[] = [];
  for (const h of spellings(host)) {
    const r = await eyes.opensPage(`https://${h}/`);
    if (!r.error) return { problems: r.url.startsWith('http:') ? ['no_https'] : [], address: r.url, why: `https открывается: ${r.url.slice(0, 80)}` };
    errors.push(r.error);
  }
  const badCert = errors.find((e) => e.startsWith('ERR_CERT_'));
  for (const h of spellings(host)) {
    const r = await eyes.opensPage(`http://${h}/`);
    // the plain address works and stays plain: browsers fall back to it by themselves and label it «Not secure»;
    // the warning page meets only those who follow a https link, so it is not called a certificate warning
    if (!r.error) return { problems: r.url.startsWith('https:') ? [] : ['no_https'], address: r.url, why: `https не открывается (${errors.join(', ')}), http открывается` };
    errors.push(r.error);
  }
  if (badCert) return { problems: ['cert'], address: null, kind: certKind(badCert, report), why: `браузер показывает предупреждение (${badCert})` };
  // a firewall that drops visitors from abroad looks the same as a dead server from here: only «no such name» and «nobody
  // answers at this address» are true for everyone
  if (errors.every((e) => /NAME_NOT_RESOLVED|CONNECTION_REFUSED|ADDRESS_UNREACHABLE/.test(e))) {
    if ((await eyes.opensPage('https://example.com/')).error) throw new Error('нет интернета: сайт не проверить');
    return { problems: ['unreachable'], address: null, why: `сайт не открывается (${[...new Set(errors)].join(', ')})` };
  }
  return { problems: ['blocked'], address: null, why: `отсюда не открывается (${[...new Set(errors)].join(', ')}), но это может быть только для нас` };
}

/** Another page of the same site, not a file and not a place on this page. */
const isOwnPage = (url: string, first: string): boolean =>
  /^https?:/i.test(url) && hostOf(url).replace(/^www\./i, '') === hostOf(first).replace(/^www\./i, '') && !samePage(url, first) && !/\.(?:pdf|jpe?g|png|gif|webp|docx?|zip|mp4)(?:[?#]|$)/i.test(url);

/** Inner pages worth opening in the browser: the dead links, and for «no booking» the pages where booking would be. */
function innerPages(report: SiteReport, first: PageSight): string[] {
  const out = report.problems.includes('broken_links') ? brokenLinks(report).map((l) => l.url) : [];
  if (report.problems.includes('no_booking') && !bookingEvidence(first.html, first.url) && !bookingLabel(first.links.map((l) => l.label))) {
    const likely = (u: string): number => (/book|appoint|schedul|reserv|regist|enrol|join|order|shop|store/i.test(u) ? 0 : /service|menu|class|pric|rate|contact/i.test(u) ? 1 : 2);
    const worth = secondLookPages(first.html, first.url, 12).sort((a, b) => likely(a) - likely(b));
    // a first page that only lets one choose («Portland | San Diego»): the booking stands a step further, under any name
    const rest = first.links.filter((l) => l.label && isOwnPage(l.url, first.url) && !worth.some((w) => samePage(w, l.url))).map((l) => l.url);
    out.push(...[...new Set([...worth, ...rest])].slice(0, 3));
  }
  return out;
}

/** What the browser has to open besides the first page to settle this report. */
export const lookFor = (report: SiteReport): SiteLook => ({ inner: (first) => withinTime(() => innerPages(report, first)) });

const hostOf = (url: string): string => new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname;

/** The report with only what a real browser confirms. A browser that could not look throws: no letter stands on a guess. */
export async function proveReport(report: SiteReport, eyes: Eyes, name?: string, nowYear = new Date().getFullYear()): Promise<SiteReport> {
  const host = hostOf(report.url);
  let door: Door | null = null;
  if (report.problems.some((p) => DOOR.includes(p))) {
    door = await knock(host, report, eyes);
    if (!door.address) return settled(report, door.problems, {}, door.why, door.kind);
    // our reader could not open the site and the browser can: nothing about the page was read
    if (report.problems.includes('unreachable')) return settled(report, ['blocked'], {}, door.why);
  }
  const look = lookFor(report);
  let sight = await eyes.lookAtSite(door?.address ?? `https://${host}/`, look);
  if (sight.computer.error && !door) {
    door = await knock(host, report, eyes);
    if (!door.address) return settled(report, door.problems, {}, door.why, door.kind);
    sight = await eyes.lookAtSite(door.address, look);
  }
  if (sight.computer.error || sight.phone.error) throw new Error(`браузер не открыл сайт (${sight.computer.error ?? sight.phone.error})`);
  return withinTime(() => throughEyes(report, sight, door, name, nowYear));
}

/** Pure part: every suspicion of the report against what the two screens show. */
export function throughEyes(report: SiteReport, sight: SiteSight, door: Pick<Door, 'problems' | 'why'> | null = null, name?: string, nowYear = new Date().getFullYear()): SiteReport {
  const { computer, phone } = sight;
  const guarded = (p: PageSight): boolean => p.status >= 400 || (p.text.trim().length < 1500 && GUARDED.test(`${p.title}\n${p.text}`));
  if (guarded(computer) || guarded(phone)) return settled(report, ['blocked'], {}, `браузеру сайт показал не себя (${computer.status || phone.status}, «${(computer.title || phone.title).slice(0, 60)}»)`);

  const c: Case = { report, sight, screens: [computer, phone], nowYear };
  const seen: SiteSeen = {};
  const problems: SiteProblem[] = [...(door?.problems ?? [])];
  const hidden: SiteProblem[] = [];
  for (const p of report.problems) {
    if (DOOR.includes(p)) {
      if (!problems.includes(p)) hidden.push(p);
      continue;
    }
    const proof = PROOF[p](c);
    if (!proof) hidden.push(p);
    else {
      problems.push(p);
      if (proof.said) seen[p] = proof.said;
    }
  }
  if (!problems.includes('closed') && c.screens.some((s) => closedText(s.text))) problems.push('closed');
  const named = name ? namesBusiness(computer.html, name) : undefined;
  const move = name ? moveOf(report.url, computer.url, name, named) : null;
  if (move?.kind === 'branch' && !problems.includes('chain')) problems.push('chain');
  const left = move?.kind === 'stranger' ? `адрес перекидывает на чужой сайт ${move.host}` : null;
  const taken = problems.includes('hijacked') ? null : (left ?? takenOver(sight, report.evidence ?? ''));
  if (taken) problems.push('hijacked');
  const many = problems.includes('chain') ? null : chainSeen(sight, report.url);
  if (many) problems.push('chain');
  const booking = hidden.includes('no_booking') ? bookingSeen(sight) : null;
  const why = [door?.why, move && !left ? `адрес ведёт на ${move.host}` : '', taken ?? '', many ?? '', booking ? `запись/заказ на экране: ${booking}` : '', hidden.length ? `на экране не подтвердилось: ${hidden.join(', ')}` : ''].filter(Boolean).join('; ');
  const screen = [...c.screens, ...sight.inner].flatMap((s) => [s.title, s.text, ...s.links.map((l) => `${l.label} ${l.url}`), ...s.brokenImages]).join('\n');
  return {
    ...settled(report, problems, seen, why),
    // a name in a script-drawn header is seen by the browser only
    ...(named !== undefined ? { nameSeen: named } : {}),
    ...(move?.kind === 'own' ? { movedTo: move.url } : {}),
    year: copyrightYear(c.screens.map((s) => s.text).join('\n'), nowYear),
    screen: flat(screen),
    about: [computer.title, computer.about].map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' — ').slice(0, 220),
  };
}

function settled(report: SiteReport, problems: SiteProblem[], seen: SiteSeen, why: string, kind = report.certKind): SiteReport {
  const { certKind: _old, ...rest } = report;
  const year = problems.includes('dated') ? Number(/\d{4}/.exec(seen.dated ?? '')?.[0] ?? report.year) : report.year;
  return {
    ...rest,
    problems,
    seen,
    ...(problems.includes('cert') && kind ? { certKind: kind } : {}),
    ...(report.signals && !problems.includes('outdated_cms') ? { signals: { ...report.signals, outdated: [] } } : {}),
    finding: findingFor(problems, report.builder, year, report.speed, kind),
    evidence: [report.evidence, why].filter(Boolean).join('; '),
    proof: PROOF_VERSION,
  };
}
