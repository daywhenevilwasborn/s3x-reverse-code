import { type CertKind, claimsOf, FIELD_POOR, type FieldSpeed, type SiteSpeed } from '@modules/leads/api';

/**
 * The first sentence and the subject of a US letter, written by code from what the browser saw. They are the two places
 * where a wrong or clumsy word costs the letter: a model given «broken_links: /massage» quoted the path as if it were a
 * name on the page, and one given «could not find a way to book» told the owner what «the check reported». The
 * writer takes both lines as they are and spends itself on the rest: whom it hurts, in this very trade.
 *
 * Every variant states only what `leads/presend.ts` can read back out of the letter and prove again before it goes.
 */
export interface FactInput {
  problem: string;
  /** what the browser saw behind the problem (SiteReport.seen), as the check words it */
  seen?: string;
  domain: string;
  speed?: SiteSpeed;
  certKind?: CertKind;
  /** Google's numbers of the real visitors on phones */
  field?: FieldSpeed;
  /** their customers order (a bakery), not book (a salon) */
  ordering: boolean;
  /** picks the variant: two letters of one day do not open alike */
  salt: number;
}

export interface LetterFact {
  fact: string;
  subject: string;
  /** the fix in the words of this very fault, when the price list's words do not fit it («the links» for one link) */
  what?: string;
}

const SUBJECT_MAX = 60;

interface DeadLink {
  label: string;
  /** the end of its address as words, when it reads like words */
  topic: string;
}

/** «Gallery» → /gallery-2, /massage → the links as a person names them. */
/**
 * Can these words stand as the name of a page («Journal», «Shop accessories»)? A button's words cannot: «Learn more page on…»,
 * «The follow this link for more info! link on…», «The learn more about our used and link…» went out as subjects, and a
 * glued address slug («on rampbeginners») went into a letter. Such a label is still quoted in the letter's fact, where it
 * is what the owner sees on the button, but the subject and the page's name say only «a link».
 */
export function namelike(words: string): boolean {
  const w = words.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!w.length || w.length > 4 || /[!?]/.test(words)) return false;
  if (/^(?:learn|read|see|view|more|click|follow|find|discover|explore|check|get|go|here|this|on|in|at|to|our|the|and|or|of|for)$/.test(w[0]!)) return false;
  if (/^(?:and|or|our|the|of|for|to|a|an|with|your)$/.test(w.at(-1)!)) return false;
  return w.every((x) => x.length <= 14);
}

export function deadLinks(seen: string): DeadLink[] {
  return seen
    .split(/,\s+(?=«|\/)/)
    .map((x) => /^(?:«(.*)» → )?(\/\S*)$/.exec(x.trim()))
    .filter((m) => m !== null)
    .map((m) => {
      const last = (m[2] ?? '').split('/').filter(Boolean).pop() ?? '';
      const words = last.replace(/\.\w+$/, '').replace(/[-_]+/g, ' ').replace(/\s+\d+$/, '').trim().toLowerCase();
      return { label: (m[1] ?? '').trim(), topic: /^[a-z][a-z ]{2,30}$/.test(words) && namelike(words) ? words : '' };
    });
}

const inQuotes = (seen: string): string => {
  const q = /"([^"]{2,60})"/.exec(seen)?.[1]?.trim() ?? '';
  return q;
};

const CERT_WHY: Record<CertKind, string> = {
  self_signed: 'the site uses a self-signed certificate',
  expired: "the site's security certificate has expired",
  mismatch: 'its security certificate was issued for a different address',
  other: "something is wrong with the site's security certificate",
};

// «an error page», never «"Page not found"»: every site words that page its own way, and the owner reads the quote against it
function linkFact(seen: string, d: string): { facts: string[]; subjects: string[]; what?: string } {
  const links = deadLinks(seen);
  // two buttons with the same words («LEARN MORE» twice) are one name to the reader
  const named = links.filter((l, i) => l.label && links.findIndex((x) => x.label.toLowerCase() === l.label.toLowerCase()) === i);
  const name = (l: DeadLink): boolean => namelike(l.label);
  const [a, b] = named;
  if (a && b) {
    return {
      facts: [`The "${a.label}" and "${b.label}" links on ${d} both open an error page.`, `On ${d}, the "${a.label}" and "${b.label}" links both lead to an error page.`],
      subjects: [...(name(a) && name(b) ? [`${a.label.toLowerCase()} and ${b.label.toLowerCase()} on ${d}`] : []), ...(name(a) ? [`${a.label.toLowerCase()} page on ${d}`] : []), `links on ${d}`],
    };
  }
  const what = links.length === 1 ? { what: 'fix that link and check the rest of the website for others like it' } : {};
  if (a) {
    return {
      facts: [`The "${a.label}" link on ${d} opens an error page.`, `On ${d}, the "${a.label}" link leads to an error page.`, `I clicked "${a.label}" on ${d} and got an error page.`],
      subjects: name(a) ? [`${a.label.toLowerCase()} page on ${d}`, `the ${a.label.toLowerCase()} link on ${d}`, `a link on ${d}`] : [`a link on ${d}`],
      ...what,
    };
  }
  const topic = links.find((l) => l.topic)?.topic;
  return {
    facts: topic
      ? [`One of the links on ${d}, to the ${topic} page, opens an error page instead.`, `On ${d}, the link to the ${topic} page leads to an error page.`]
      : [`One of the links on ${d} opens an error page.`, `On ${d}, one of the links leads to an error page.`],
    subjects: topic ? [`${topic} page on ${d}`, `a link on ${d}`] : [`a link on ${d}`],
    ...what,
  };
}

function variants(i: FactInput): { facts: string[]; subjects: string[]; what?: string } | null {
  const d = i.domain;
  const seen = i.seen ?? '';
  switch (i.problem) {
    case 'broken_links':
      return linkFact(seen, d);
    case 'placeholder': {
      const q = inQuotes(seen);
      if (!q) return null;
      return {
        facts: [`${d} still shows template text to visitors: "${q}".`, `On ${d}, the template text "${q}" is still where your own words should be.`, `There is still template text on ${d}: "${q}".`],
        subjects: [`text on ${d}`, `a line of text on ${d}`],
      };
    }
    case 'raw_code': {
      const q = inQuotes(seen);
      const tail = q ? `: "${q}"` : '';
      return { facts: [`On ${d}, a piece of website code shows up as plain text${tail}.`, `Visitors to ${d} can see a piece of website code as plain text${tail}.`], subjects: [`a line of code on ${d}`, `text on ${d}`] };
    }
    case 'broken_media': {
      const n = seen.split(', ').filter(Boolean).length;
      if (n <= 1) return { facts: [`One of the images on ${d} doesn't load.`, `On ${d}, one of the images doesn't load.`], subjects: [`an image on ${d}`], what: 'bring back the missing image (or replace it) and check every page for more' };
      return { facts: [`${n === 2 ? 'Two' : 'Some'} of the images on ${d} don't load.`, `On ${d}, ${n === 2 ? 'two' : 'some'} of the images don't load.`], subjects: [`images on ${d}`, `photos on ${d}`] };
    }
    case 'no_booking':
      return i.ordering
        ? { facts: [`I couldn't find a way to order online on ${d}.`, `I couldn't find a way to place an order online on ${d}.`], subjects: [`ordering on ${d}`, `online orders on ${d}`] }
        : { facts: [`I couldn't find a way to book online on ${d}.`, `I couldn't find a way to book a time online on ${d}.`], subjects: [`booking on ${d}`, `online booking on ${d}`] };
    case 'slow': {
      if (!i.speed) return null;
      const s = i.speed.lcp.toFixed(1).replace(/\.0$/, '');
      return {
        facts: [
          `Google's phone test (PageSpeed) gives ${d} ${i.speed.score} out of 100, and the main content takes about ${s} seconds to appear on a typical mobile connection.`,
          `On a typical mobile connection the main content of ${d} takes about ${s} seconds to appear, and Google's phone test (PageSpeed) gives the site ${i.speed.score} out of 100.`,
        ],
        subjects: [`${d} on a phone`, `opening ${d} on a phone`],
      };
    }
    case 'field_slow': {
      // one visit in four is what the 75th percentile means; the owner finds the same numbers on pagespeed.web.dev
      const f = i.field;
      if (!f) return null;
      const lcp = f.lcp !== null && f.lcp > FIELD_POOR.lcp;
      const sec = (lcp ? f.lcp! : (f.inp ?? 0) / 1000).toFixed(1).replace(/\.0$/, '');
      const what = lcp ? `takes ${sec} seconds or more to show its main content` : `takes ${sec} seconds or more to respond to a tap`;
      if (!lcp && !(f.inp !== null && f.inp > FIELD_POOR.inp)) return null;
      return {
        facts: [
          `Google's data from real visitors shows that on phones, ${d} ${what} in one visit out of four.`,
          `According to Google's data from real visitors, on phones ${d} ${what} in one visit out of four.`,
        ],
        subjects: [`${d} for phone visitors`, `phone visitors on ${d}`],
      };
    }
    case 'cert':
      return { facts: [`When I open ${d}, the browser shows a "Not secure" warning before the page: ${CERT_WHY[i.certKind ?? 'other']}.`], subjects: [`${d} shows "Not secure"`] };
    case 'no_https':
      return { facts: [`${d} opens without HTTPS, so browsers label it "Not secure".`, `Browsers label ${d} "Not secure", because it opens without HTTPS.`], subjects: [`${d} shows "Not secure"`] };
    case 'unreachable':
      return { facts: [`${d} doesn't load: the browser shows an error instead of the website.`, `When I open ${d}, the website doesn't load, only a browser error.`], subjects: [`opening ${d}`, `${d} today`] };
    case 'legacy':
    case 'no_mobile':
      return { facts: [`On a phone, ${d} shows a shrunken desktop version of the page.`, `${d} doesn't fit a phone screen: it opens as a shrunken desktop page.`], subjects: [`${d} on a phone`] };
    case 'outdated_cms': {
      const parts = seen.split(', ').filter(Boolean).slice(0, 2).join(' and ');
      return { facts: [`${d} runs on outdated software${parts ? ` (${parts})` : ''}.`], subjects: [`software behind ${d}`] };
    }
    default:
      return null;
  }
}

/** Null = the code has no sentence for this problem; the writer then words it from the check itself. */
export function letterFact(input: FactInput): LetterFact | null {
  const v = variants(input);
  if (!v) return null;
  const subjects = v.subjects.filter((s) => s.length <= SUBJECT_MAX);
  return {
    fact: v.facts[input.salt % v.facts.length]!,
    // a long domain makes every subject long: the shortest goes whole, never cut inside the domain («…greatbasinbicycl»)
    subject: subjects.length ? subjects[input.salt % subjects.length]! : [...v.subjects].sort((x, y) => x.length - y.length)[0]!,
    ...(v.what ? { what: v.what } : {}),
  };
}

/** A second finding as «I also noticed …» names it, in the number it was found in. */
export function alsoFact(problem: string, seen: string | undefined, usual: string): string {
  if (problem === 'broken_links' && seen && deadLinks(seen).length === 1) return 'a link that leads to an error page';
  if (problem === 'broken_media' && seen && !seen.includes(', ')) return "an image that doesn't load";
  return usual;
}

/** The address as the letter writes it: no protocol, no www, no path. */
export function domainOf(url: string): string {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

const GREETED = /^\s*(?:hi|hello|hey|good (?:morning|afternoon))\b[^\n]{0,40}(?:\n|$)/i;

/**
 * Puts the ready subject and first sentence into the writer's draft, whatever it made of them: a model asked to copy a
 * sentence still «improves» it («…, as the check noted "…"»), and that one sentence is what the owner of the site checks
 * first. What else its first paragraph says stays, unless it states facts of its own. An answer without a letter is
 * left alone.
 */
export function pinFact(draft: string, ready: Pick<LetterFact, 'fact' | 'subject'>): string {
  const at = /\*\*(?:Текст|Черновик|Письмо):\*\*[ \t]*\n?/i.exec(draft);
  if (!at || !/\*\*Тема:\*\*/i.test(draft)) return draft;
  const head = draft.slice(0, at.index).replace(/(\*\*Тема:\*\*)[^\n]*/i, (_m, mark: string) => `${mark} ${ready.subject}`);
  const body = draft.slice(at.index + at[0].length).trimStart();
  const hello = GREETED.exec(body)?.[0] ?? '';
  const rest = body.slice(hello.length).trimStart();
  const cut = rest.search(/\n\s*\n/);
  const first = cut < 0 ? rest : rest.slice(0, cut);
  const after = cut < 0 ? '' : rest.slice(cut).trimStart();
  const own = first
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((x) => x.trim() && x.trim() !== ready.fact && !claimsOf(x).length)
    .join(' ')
    .trim();
  return `${head}${at[0].trimEnd()}\n${[hello.trim() || 'Hi,', ready.fact, own, after].filter(Boolean).join('\n\n')}`;
}

/**
 * A letter drafted before the names were checked keeps a button's words as a page name: «The learn more about our used and
 * link on ravellane.com», «Read more page on…», «…to the on rampbeginners page, opens…». Said plainly, at the last step.
 */
export function plainLinkWords(subject: string, body: string): { subject: string; body: string } {
  const m = /^(?:the )?(.+?) (?:link|page) on ([a-z0-9-]+(?:\.[a-z0-9-]+)+)\s*$/i.exec(subject.trim());
  const subj = m && !/^(?:a|an)$/i.test(m[1]!) && !namelike(m[1]!.replace(/^(?:a|an|links?)\s+/i, '')) ? `A link on ${m[2]}` : subject;
  const text = body.replace(/One of the links on (\S+), to the ([^,]+?) page, opens an error page instead\./g, (all, d: string, page: string) => (namelike(page) ? all : `One of the links on ${d} opens an error page.`));
  return { subject: subj, body: text };
}

