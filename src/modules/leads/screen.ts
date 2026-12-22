import type { SiteProblem, SiteReport, SiteSpeed } from './site-check';
import { fieldSlowness, type SiteSignals } from './signals-shared';

/**
 * How strong a reason there is to write to a lead, from what its site really looks like. The aim is not to throw leads away:
 * every lead is looked at, the strongest reasons are offered first, the weak ones wait (their reason may become stronger
 * as our own samples improve) and are looked at again before they are offered.
 *
 *   pending  not looked at yet
 *   strong   a real, showable problem: worth writing now (queued, best first)
 *   weak     the site works, only soft signs: kept for later
 *   nosite   no site of its own to look at (social page only, or none): kept for a manual look
 *   gone     the site worked before and does not now: the business may have closed, never offered without a manual check
 *   error    the check itself failed (network): tried again later
 */
export const SCREEN_STATES = ['pending', 'strong', 'weak', 'nosite', 'gone', 'error'] as const;
export type ScreenState = (typeof SCREEN_STATES)[number];

/** how much each showable problem weighs; below STRONG_FROM the lead waits */
const WEIGHT: Record<SiteProblem, number> = {
  unreachable: 6,
  parked: 6,
  flash: 5,
  cert: 5,
  no_https: 4,
  legacy: 4,
  no_mobile: 3,
  slow: 4,
  chain: 0,
  dated: 2,
  no_tel: 1,
  no_booking: 1,
  raw_code: 4,
  // what a visitor sees broken is a reason on its own
  placeholder: 4,
  broken_media: 4,
  broken_links: 4,
  closed: 0,
  blocked: 0,
  hijacked: 0,
  // old software with publicly known holes (the «site protection» fix): real, but nobody sees it, so no letter starts with it
  outdated_cms: 1,
  // slow for the site's own real visitors on phones (Google's field data): the reason to write to a busy site with nothing broken
  field_slow: 4,
};

/** niches where people expect to book or order online: there a missing way to do it is a reason on its own */
const BOOKING_NICHE = /dent|stomat|salon|fryz|hair|barber|nail|paznok|beauty|kosmet|spa|massage|masaż|yoga|joga|pilates|fitness|gym|tattoo|tatua|bak|piekar|cake|tort|florist|kwiac|restaurant|restaur|pizza|sushi|chiro|dance|tańc|martial|karate|judo|taekwondo|sztuk walki|music school|muzyczn|escape|optic|optyk|groom/i;

export const STRONG_FROM = 4;
/** a result older than this is looked at again before the lead is offered */
export const STALE_DAYS = 7;

export interface ScreenDetail {
  problems: SiteProblem[];
  builder: string | null;
  year: number | null;
  /** the page answered at all */
  reachable: boolean;
  /** the business may be closed (the site is dead): find out it is open before writing */
  checkAlive: boolean;
  /** Google PageSpeed on a phone, once measured */
  speed?: SiteSpeed;
  /** buying signals of the home page: ads, AI readiness, who made the site */
  signals?: SiteSignals;
  /** a real browser confirmed the problems, under the rules of this number (visitor-eyes.ts); absent = only the code was read */
  proof?: number;
}

export interface ScreenResult {
  state: ScreenState;
  score: number;
  detail: ScreenDetail;
}

const DEAD: readonly SiteProblem[] = ['unreachable', 'parked'];

/**
 * 'field_slow' joins the problems when Google's data says the site is slow for its real visitors on phones, the site
 * opens, is the business's own (not a builder's: there the speed is the platform's) and the lab test did not say «slow»
 * already. It is how a busy site with nothing broken gets a letter: 1595 sites with real visits had none.
 */
export function withFieldSlow(problems: readonly SiteProblem[], signals: SiteSignals | undefined, builder: string | null): SiteProblem[] {
  // nothing known of Google's numbers here (a verdict judged again from the stored problems): what was found stays
  if (signals?.field === undefined) return [...problems];
  const out: SiteProblem[] = problems.filter((p) => p !== 'field_slow');
  const stop: readonly SiteProblem[] = ['unreachable', 'parked', 'blocked', 'closed', 'hijacked', 'chain', 'slow'];
  const open = !out.some((p) => stop.includes(p));
  if (open && !builder && fieldSlowness(signals?.field)) out.push('field_slow');
  return out;
}

/** `wasReachable`: what the last look said (null = never looked), to tell a site that went down from one that never worked. */
export function screenOf(report: SiteReport, wasReachable: boolean | null, niche = ''): ScreenResult {
  const problems = withFieldSlow(report.problems, report.signals, report.builder);
  // on a site builder (Squarespace, Wix, Square…) the speed and the age of the code are the platform's: nothing of ours to
  // sell. Counted as strong, such leads filled the stock, the search slept four days and the writer threw each of them out
  const weight = (p: SiteProblem): number => (report.builder && (p === 'slow' || p === 'outdated_cms' || p === 'field_slow') ? 0 : p === 'no_booking' && BOOKING_NICHE.test(niche) ? 4 : WEIGHT[p]);
  const reachable = !problems.includes('unreachable');
  const dead = problems.some((p) => DEAD.includes(p));
  const score = Math.min(10, problems.reduce((sum, p) => sum + weight(p), 0));
  const detail: ScreenDetail = {
    problems: [...problems],
    builder: report.builder,
    year: report.year,
    reachable,
    checkAlive: dead,
    ...(report.speed ? { speed: report.speed } : {}),
    ...(report.signals ? { signals: report.signals } : {}),
    ...(report.proof ? { proof: report.proof } : {}),
  };
  // an error page to our check: look again later, claim nothing
  if (problems.includes('blocked')) return { state: 'error', score: 0, detail };
  // a franchise: nothing to write to a single studio about its head office's site
  if (problems.includes('chain')) return { state: 'weak', score: 0, detail };
  if (problems.includes('closed')) return { state: 'gone', score, detail: { ...detail, checkAlive: true } };
  // the domain shows somebody else's (spam) site now: the business is not there, nothing to write about
  if (problems.includes('hijacked')) return { state: 'gone', score: 0, detail };
  if (wasReachable === true && dead) return { state: 'gone', score, detail };
  return { state: score >= STRONG_FROM ? 'strong' : 'weak', score, detail };
}

export function parseDetail(json: string): ScreenDetail | null {
  try {
    const raw = JSON.parse(json) as Partial<ScreenDetail>;
    return Array.isArray(raw.problems)
      ? {
          problems: raw.problems,
          builder: raw.builder ?? null,
          year: raw.year ?? null,
          reachable: raw.reachable !== false,
          checkAlive: raw.checkAlive === true,
          ...(raw.speed && typeof raw.speed.score === 'number' ? { speed: raw.speed } : {}),
          ...(raw.signals && typeof raw.signals.words === 'number' ? { signals: raw.signals } : {}),
          ...(typeof raw.proof === 'number' ? { proof: raw.proof } : {}),
        }
      : null;
  } catch {
    return null;
  }
}
