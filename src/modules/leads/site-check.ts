import http from 'node:http';
import https from 'node:https';

/**
 * What is wrong with a lead's website, found by reading it the way a visitor's browser would, and a sentence for the
 * letter that says so. Only things that can be shown are reported: a broken certificate, a site that does not load, Flash,
 * no phone layout, an old copyright year, no way to book or order.
 */
export type SiteProblem = 'cert' | 'no_https' | 'unreachable' | 'parked' | 'flash' | 'no_mobile' | 'legacy' | 'dated' | 'no_booking';

export interface SiteReport {
  url: string;
  problems: SiteProblem[];
  builder: string | null;
  year: number | null;
  /** one clause that continues "I came across {name} and …"; empty when nothing worth saying was found */
  finding: string;
}

interface Fetched {
  html: string;
  finalUrl: string;
  certProblem: boolean;
  httpsFailed: boolean;
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36';
const CERT_CODES = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|EXPIRED|SSL/i;

function request(url: string, verify: boolean, hops = 0): Promise<{ html: string; finalUrl: string }> {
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
          if (size <= 300_000) chunks.push(chunk);
        });
        res.on('end', () => resolve({ html: Buffer.concat(chunks).toString('utf8'), finalUrl: target.toString() }));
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
      return { html: '', finalUrl: `https://${broken}/`, certProblem: true, httpsFailed: false };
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

/** Pure part: what the page itself says. */
export function analyzeHtml(html: string, nowYear: number): { problems: SiteProblem[]; builder: string | null; year: number | null } {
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
  const hasBooking = /book(?:ing)?\b|appointment|reserv|order online|order now|schedule|calendly|opentable|toasttab|squareup|buy tickets|shop now|add to cart/i.test(text);
  if (text.length > 600 && !hasBooking) problems.push('no_booking');
  return { problems, builder, year };
}

export function findingFor(problems: readonly SiteProblem[], builder: string | null, year: number | null): string {
  const has = (p: SiteProblem) => problems.includes(p);
  let main = '';
  if (has('cert')) main = 'noticed that your website shows a browser security warning (the HTTPS certificate does not match the domain or has expired), so some visitors may leave before they see anything.';
  else if (has('unreachable') || has('parked')) main = 'noticed that your website does not load right now, so people who search for you cannot find your hours, menu or location.';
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
  const page = analyzeHtml(fetched.html, nowYear);
  const problems: SiteProblem[] = [...page.problems];
  if (fetched.certProblem) problems.unshift('cert');
  if (fetched.httpsFailed) problems.unshift('no_https');
  return { url: rawUrl, problems, builder: page.builder, year: page.year, finding: findingFor(problems, page.builder, page.year) };
}
