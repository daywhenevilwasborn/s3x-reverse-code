import { gigsService } from '@modules/gigs/api';
import type { Gig } from '@modules/gigs/contract';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { isPaused, refused, wallSince } from '@main/core/site-pause';
import type { Resolve } from '@main/web/public-address';
import { searchRests, webSearch } from '@main/web/search';
import type { CaseRow, FirmAnswer, FirmAsk, FirmChoice, FirmMark } from '../contract';
import { hostOf, registrable } from '../dossier/recognise';
import { entities } from '../dossier/registers';
import type { DossierService } from '../dossier/service';
import { frontTitle, readAd, type Ad } from './ad';
import { akin, bearsFirm, boardOf, cluesOf, likelySites, namesake, ownAddress, type Clue } from './clues';

/** The ad a dossier is made for: the order or the page it came from. */
interface Origin {
  url: string;
  title: string;
}

/** What is known of an ad before anything is looked up. */
interface Known {
  origin: Origin | null;
  title: string;
  firm: string;
  clues: Clue[];
  closed: boolean;
}

const CHOICES_MAX = 6;
const HITS = 8;
/** longer than a name, a number or an address: the words of an ad put in by hand */
const PASTED = 160;
const REFUSED = /HTTP (?:401|403|429|503)\b/;
/** boards where the «client» is a nickname or a person as often as a firm */
const NICKNAMES = /^(?:useme|reddit)/;

const row = ({ id, query, kind, title, lon, lat, note, flags, createdAt, checkedAt }: CaseRow): CaseRow => ({ id, query, kind, title, lon, lat, note, flags, createdAt, checkedAt });

/** «Проверить фирму»: from an order, a vacancy, a link to an ad or its words to the dossier on whoever placed it. */
export class FirmService {
  constructor(
    private readonly ctx: AppContext,
    private readonly dossiers: DossierService,
    private readonly resolve?: Resolve,
  ) {}

  /** Which of these orders have a firm to check, and what was found out already. The others are not in the answer. */
  marks(gigIds: readonly number[]): FirmMark[] {
    const gigs = gigsService(this.ctx).many(gigIds);
    if (gigs.length === 0) return [];
    const links = this.ctx.db.prepare(`SELECT url, case_id AS id FROM osint_checks WHERE url IN (${gigs.map(() => '?').join(',')})`).all(...gigs.map((g) => g.url)) as { url: string; id: number }[];
    const done = new Map(links.map((l) => [l.url, l.id]));
    return gigs.flatMap((g): FirmMark[] => {
      const id = done.get(g.url);
      if (id !== undefined) return [{ gigId: g.id, case: row(this.dossiers.get(id)) }];
      return firmOf(g) || cluesOf(wordsOf(g)).length > 0 ? [{ gigId: g.id, case: null }] : [];
    });
  }

  /** Makes the dossier when it is clear whose the ad is; otherwise gives what the owner may choose from. */
  async ask({ gigId, text, url }: FirmAsk): Promise<FirmAnswer> {
    const gig = gigId === undefined ? null : gigsService(this.ctx).get(gigId);
    const from = gig ? { url: gig.url, title: gig.title } : url ? { url, title: hostOf(url) ?? url } : null;
    const known = text === undefined ? await this.ofGig(gig!) : await this.ofText(text, from);
    if ('query' in known) return { found: await this.keep(known.query, known.origin), title: '', firm: '', url: known.origin?.url ?? '', choices: [], closed: false, silent: false };
    const about = { title: known.title, firm: known.firm, url: known.origin?.url ?? '' };
    const sure = known.clues.find((c) => c.sure);
    if (sure) return { ...about, found: await this.keep(sure.query, known.origin), choices: [], closed: false, silent: false };
    const mentioned = known.clues.map((c): FirmChoice => ({ query: c.query, title: c.query, why: c.why, url: hostOf(c.query) ? `https://${c.query}/` : '' }));
    const named = known.firm ? await this.candidates(known.firm) : { list: [], silent: false };
    const choices = [...new Map([...mentioned, ...named.list].map((c) => [c.query, c])).values()].slice(0, CHOICES_MAX);
    return { ...about, found: null, choices, closed: known.closed, silent: named.silent };
  }

  /** The owner said which one it is. */
  async pick(query: string, { gigId, url, title }: { gigId?: number | undefined; url?: string | undefined; title?: string | undefined }): Promise<CaseRow> {
    const gig = gigId === undefined ? null : gigsService(this.ctx).get(gigId);
    return this.keep(query, gig ? { url: gig.url, title: gig.title } : url ? { url, title: title || url } : null);
  }

  private async keep(query: string, origin: Origin | null): Promise<CaseRow> {
    const found = await this.dossiers.investigate(query, origin?.url);
    if (origin) {
      this.ctx.db
        .prepare('INSERT INTO osint_checks (url, title, case_id, checked_at) VALUES (?, ?, ?, ?) ON CONFLICT (url) DO UPDATE SET title = excluded.title, case_id = excluded.case_id, checked_at = excluded.checked_at')
        .run(origin.url, origin.title.slice(0, 300), found.id, nowIso(this.ctx.clock));
    }
    return row(found);
  }

  /** The ad's own page knows more than the feed did; a board that lets only a browser in leaves us with the feed's words. */
  private async ofGig(gig: Gig): Promise<Known> {
    const { ad } = await this.open(gig.url);
    const firm = firmOf(gig) || (ad?.firm ?? '');
    const clues = [...cluesFrom(ad), ...cluesOf(wordsOf(gig)), ...siteName(firm)];
    return { origin: { url: gig.url, title: gig.title }, title: gig.title, firm, clues, closed: false };
  }

  /** What the owner put in: a link to an ad, the words of one, or simply a site, a number or a name. */
  private async ofText(raw: string, origin: Origin | null): Promise<Known | { query: string; origin: Origin | null }> {
    const text = raw.trim();
    const host = hostOf(text);
    if (host) {
      const url = /^https?:\/\//i.test(text) ? text : `https://${text}`;
      const { pathname, search } = new URL(url);
      if (pathname === '/' && !search) return { query: text, origin };
      const { ad, closed } = await this.open(url);
      const board = boardOf(host) !== '';
      // a page of an ordinary site is asked about as the site itself
      if (!board && !ad?.posting) return { query: host, origin };
      const title = ad?.title || host;
      // a vacancy on the firm's own site: the site is the answer when the page names no other
      const clues = [...cluesFrom(ad), ...siteName(ad?.firm ?? ''), ...(board || !ownAddress(host) ? [] : [{ query: host, why: 'site' as const, sure: true }])];
      return { origin: origin ?? { url, title }, title, firm: ad?.firm ?? '', clues, closed };
    }
    if (text.length <= PASTED && !text.includes('\n')) return { query: text, origin };
    return { origin, title: '', firm: '', clues: cluesOf(text), closed: false };
  }

  /** Reads an ad once; a site that refused is left alone for some hours, and its wall is never got round. */
  private async open(url: string): Promise<{ ad: Ad | null; closed: boolean }> {
    const host = hostOf(url);
    if (!host) return { ad: null, closed: false };
    const site = boardOf(host) || host;
    const key = `ad.${site}`;
    if (isPaused(this.ctx, key) || (site === 'useme.com' && wallSince(this.ctx, 'useme'))) return { ad: null, closed: true };
    try {
      return { ad: await readAd(this.ctx, url, this.resolve), closed: false };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const closed = REFUSED.test(message);
      if (closed) refused(this.ctx, key);
      this.ctx.log.info('osint: an ad did not open', { site, error: message });
      return { ad: null, closed };
    }
  }

  /** Firms with this name in the world register, sites of a like name in the search, and those whose address is the name. */
  private async candidates(firm: string): Promise<{ list: FirmChoice[]; silent: boolean }> {
    let silent = false;
    const quiet = (name: string) => (e: unknown) => {
      silent ||= name === 'search';
      this.ctx.log.info('osint: a source did not answer', { source: name, error: e instanceof Error ? e.message : String(e) });
      return [];
    };
    const guesses = Promise.all(likelySites(firm).map(async (host) => ({ host, title: await frontTitle(this.ctx, host, this.resolve) })));
    const [listed, hits, guessed] = await Promise.all([entities(this.ctx, firm).catch(quiet('gleif')), webSearch(this.ctx.http, this.ctx.clock, `${firm} firma`, 'pl', HITS).catch(quiet('search')), guesses]);
    const choiceOf = (site: string, title: string): FirmChoice => ({ query: site, title, why: 'web', url: `https://${site}/` });
    const sites = hits.flatMap((h): FirmChoice[] => {
      const host = hostOf(h.url) ?? '';
      // «app.», «help.» and the front page are one firm: one choice for all of them, the first found
      const { root, platform } = registrable(host);
      return host && ownAddress(host) && akin(host, firm) ? [choiceOf(platform ? host : root, h.title.slice(0, 160))] : [];
    });
    const registered = listed.flatMap((f) => {
      const legal = f.value.split(' · ')[0]!;
      const like = f.key === 'name.entity' ? namesake(firm, legal) : '';
      return like ? [{ like, choice: { query: f.look ?? legal, title: f.value, why: 'register', url: f.url } satisfies FirmChoice }] : [];
    });
    // an address that is the name says much in Poland and little for an everyday word: the owner sees its title
    const direct = guessed.flatMap((g): FirmChoice[] => (g.title ? [{ query: g.host, title: g.title, why: 'address', url: `https://${g.host}/` }] : []));
    const of = (like: string) => registered.filter((r) => r.like === like).map((r) => r.choice);
    return { list: [...new Map([...of('same'), ...direct, ...sites, ...of('near')].map((c) => [c.query, c])).values()], silent: silent || (hits.length === 0 && searchRests()) };
  }
}

const wordsOf = (gig: Gig): string => `${gig.title}\n${gig.summary}`;
const firmOf = (gig: Gig): string => (!NICKNAMES.test(gig.source) || bearsFirm(gig.company) ? gig.company : '');
/** Some sign with their address: the name is the site then. */
const siteName = (firm: string): Clue[] => {
  const host = hostOf(firm) ?? '';
  return host && ownAddress(host) ? [{ query: host, why: 'site', sure: true }] : [];
};
const cluesFrom = (ad: Ad | null): Clue[] => (ad ? [...(ad.site ? [{ query: ad.site, why: 'site' as const, sure: true }] : []), ...cluesOf(ad.text)] : []);
