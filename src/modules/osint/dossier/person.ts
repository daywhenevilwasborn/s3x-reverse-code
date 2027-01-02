import { readCappedText } from '@main/web/body';
import { decodeEntities } from '@main/web/html';
import { openPublic } from '@main/web/open';
import { webSearch } from '@main/web/search';
import { DeskError } from '@shared/ipc';
import type { CaseFact } from '../contract';
import { getJson, getText, isoOf, str, UA, type FeedDeps } from '../feeds/common';
import { hostOf } from './recognise';
import { contactsIn, contactsOnSite, linksIn, nickIn, SOCIAL, SOCIAL_HOSTS } from './social';

/**
 * The public trail of a person: the profiles they opened themselves under a nick, what open catalogues say of a public
 * name, and pages that mention it. Meant for checking who one is going to work with.
 *
 * A mail address or a phone is shown in one case only: the person wrote it into an open profile or put it on their own
 * site for strangers to use (`person.contact`, always with the page it stands on). What is never collected, whatever a
 * source gives: a home address or the place a person lives, a birthday, the family, a face, anything out of a leak or a
 * base of numbers. Such words are cut out of what the sources say (`scrub`), and sites that trade in them are left out
 * of the search (`BROKERS`). A mail address or a phone is not taken as a question either.
 */
export type AskedPerson = { nick: string } | { name: string; about: string };

const NICK = /^[A-Za-z0-9_](?:[A-Za-z0-9._-]{0,37}[A-Za-z0-9_])?$/;
/** the places where the first part of a path is the nick */
const PROFILE_HOSTS = ['github.com', 'gitlab.com', 'codeberg.org', 'dev.to', 'keybase.io', ...SOCIAL_HOSTS];

/** «@nick», a link to a profile, or «Name Surname, what he does»: the words after the comma tell namesakes apart. */
export function recognisePerson(raw: string): AskedPerson {
  const text = raw.trim().replace(/\s+/g, ' ');
  if (/^[^\s/]+@[^\s/]+\.[^\s/]+$/.test(text) || /^\+?[\d\s()-]{7,}$/.test(text)) throw new DeskError('VALIDATION', 'Ищу по нику или имени. По почте и телефону людей не ищу.');
  const url = /^https?:/i.test(text) ? text : `https://${text}`;
  const host = /[/.]/.test(text) && !text.includes(' ') ? (nickIn(url) ? hostIn(url) : hostOf(text)) : null;
  if (host) {
    const first = nickIn(url) || (PROFILE_HOSTS.includes(host) && !SOCIAL_HOSTS.includes(host) ? (new URL(url).pathname.split('/')[1] ?? '').replace(/^@/, '') : '');
    if (NICK.test(first)) return { nick: first };
    if (PROFILE_HOSTS.includes(host)) throw new DeskError('VALIDATION', 'В этой ссылке нет ника. Открой сам профиль и скопируй его адрес.');
  }
  const bare = text.replace(/^@/, '');
  if (!bare.includes(' ') && NICK.test(bare)) return { nick: bare };
  const [name = '', ...rest] = text.split(',');
  if (!/^[\p{L}][\p{L}\p{M}'’.-]*(?: [\p{L}][\p{L}\p{M}'’.-]*){1,4}$/u.test(name.trim())) throw new DeskError('VALIDATION', 'Введи ник, ссылку на профиль или имя с фамилией.');
  return { name: name.trim(), about: rest.join(',').trim().slice(0, 80) };
}

export const personSubject = (p: AskedPerson): string => ('nick' in p ? `@${p.nick.toLowerCase()}` : p.about ? `${p.name}, ${p.about}` : p.name);

/** «Husband, dad, engineer»: of such a line only the engineer is the dossier's business. */
const FAMILY = /(?:^|(?<=[,.;|•·\n]))[^,.;|•·\n]*(?<!\p{L})(?:husband|wife|dad|daddy|father|mom|mum|mother|married|kids|children|son|daughter|муж|жена|папа|отец|мама|мать|дети|женат|замужем|mąż|żona|tata|ojciec|mama|matka|dzieci)(?!\p{L})[^,.;|•·\n]*[,.;|•·]?/giu;

/** Mail addresses, phones and street addresses are cut out of the prose; a contact given openly has a line of its own. */
export function scrub(text: string): string {
  return decodeEntities(text.replace(/<[^>]+>/g, ' '))
    .replace(FAMILY, ' ')
    .replace(/[\w.+-]+\s?(?:@|\(at\)|\[at\])\s?[\w-]+(?:\.[\w-]+)+/gi, '…')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '…')
    .replace(/\b(?:ul|al|os)\.\s?\p{Lu}[\p{L} ]{2,30}\d+\w?(?:\/\d+)?/gu, '…')
    .replace(/\b\d{1,5} (?:\p{Lu}\p{L}+ ){1,3}(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr)\b\.?/giu, '…')
    .replace(/\s+/g, ' ')
    .trim();
}

const fact = (key: string, value: string, source: string, url: string, look = ''): CaseFact[] => (value ? [{ key, value: value.slice(0, 400), source, url, ...(look ? { look } : {}) }] : []);

/** What one profile says. `links` = every other place it names as its own. */
export interface Profile {
  source: string;
  url: string;
  name: string;
  since: string;
  says: string;
  work: string;
  links: string[];
  /** written into the open profile for strangers to use */
  contacts: string[];
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as unknown[]).map(obj) : []);
const web = (v: unknown): string => {
  const s = str(v);
  return !s ? '' : /^https?:\/\//i.test(s) ? s : /^[\w.-]+\.[a-z]{2,}(?:\/\S*)?$/i.test(s) ? `https://${s}` : '';
};
const handle = (site: string, v: unknown): string => (NICK.test(str(v)) ? `https://${site}/${str(v)}` : '');

type Reader = { source: string; ask: (nick: string) => string; read: (j: unknown, nick: string) => Profile | null; page?: true };
const made = (source: string, url: string, p: Partial<Omit<Profile, 'source' | 'url'>>): Profile => ({ source, url, name: scrub(p.name ?? ''), since: p.since ?? '', says: scrub(p.says ?? '').replace(/^[\s,.;|•·…]+$/, ''), work: scrub(p.work ?? ''), links: [...(p.links ?? []).filter(Boolean), ...linksIn(p.says ?? '')], contacts: contactsIn([...(p.contacts ?? []), p.says ?? ''].join(' , ')) });
const day = (v: unknown): string => isoOf(v)?.slice(0, 10) ?? '';

/** Places with an open door for programs. The place a person names as his own is not read from any of them. */
export const READERS: Reader[] = [
  {
    source: 'GitHub',
    ask: (n) => `https://api.github.com/users/${n}`,
    read: (j, n) => {
      const u = obj(j);
      if (!u['login'] || str(u['type']) === 'Organization') return null;
      return made('GitHub', `https://github.com/${n}`, { name: str(u['name']), since: day(u['created_at']), says: str(u['bio']), work: str(u['company']), contacts: [str(u['email'])], links: [web(u['blog']), handle('x.com', u['twitter_username'])] });
    },
  },
  {
    source: 'GitLab',
    ask: (n) => `https://gitlab.com/api/v4/users?username=${n}`,
    read: (j, n) => {
      const u = list(j)[0];
      return u ? made('GitLab', `https://gitlab.com/${n}`, { name: str(u['name']) }) : null;
    },
  },
  {
    source: 'Codeberg',
    ask: (n) => `https://codeberg.org/api/v1/users/${n}`,
    read: (j, n) => {
      const u = obj(j);
      return u['login'] ? made('Codeberg', `https://codeberg.org/${n}`, { name: str(u['full_name']), since: day(u['created']), says: str(u['description']), links: [web(u['website'])] }) : null;
    },
  },
  {
    source: 'DEV',
    ask: (n) => `https://dev.to/api/users/by_username?url=${n}`,
    read: (j, n) => {
      const u = obj(j);
      return u['username'] ? made('DEV', `https://dev.to/${n}`, { name: str(u['name']), says: str(u['summary']), links: [web(u['website_url']), handle('github.com', u['github_username']), handle('x.com', u['twitter_username'])] }) : null;
    },
  },
  {
    source: 'Hacker News',
    ask: (n) => `https://hacker-news.firebaseio.com/v0/user/${n}.json`,
    read: (j, n) => {
      const u = obj(j);
      return u['id'] ? made('Hacker News', `https://news.ycombinator.com/user?id=${n}`, { since: day(u['created']), says: str(u['about']) }) : null;
    },
  },
  {
    source: 'Keybase',
    ask: (n) => `https://keybase.io/_/api/1.0/user/lookup.json?usernames=${n}&fields=basics,profile,proofs_summary`,
    read: (j, n) => {
      const u = list(obj(j)['them'])[0];
      if (!u || !u['basics']) return null;
      const proofs = list(obj(u['proofs_summary'])['all']);
      return made('Keybase', `https://keybase.io/${n}`, { name: str(obj(u['profile'])['full_name']), says: str(obj(u['profile'])['bio']), links: proofs.map((p) => web(p['service_url'])) });
    },
  },
  {
    source: 'Bluesky',
    ask: (n) => `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${n}.bsky.social`,
    read: (j, n) => {
      const u = obj(j);
      return u['did'] ? made('Bluesky', `https://bsky.app/profile/${n}.bsky.social`, { name: str(u['displayName']), since: day(u['createdAt']), says: str(u['description']) }) : null;
    },
  },
  {
    source: 'Mastodon',
    ask: (n) => `https://mastodon.social/api/v1/accounts/lookup?acct=${n}`,
    read: (j, n) => {
      const u = obj(j);
      // the person may have asked not to be found by search: then he is not
      if (!u['id'] || u['discoverable'] === false) return null;
      const links = list(u['fields']).map((f) => web(/href="([^"]+)"/.exec(str(f['value']))?.[1]));
      return made('Mastodon', `https://mastodon.social/@${n}`, { name: str(u['display_name']), since: day(u['created_at']), says: str(u['note']), links });
    },
  },
  ...SOCIAL.map((site): Reader => ({
    source: site.source,
    page: true,
    ask: site.ask ?? site.url,
    read: (body, n) => {
      const seen = site.read(str(body), n);
      return seen ? made(site.source, site.url(n), seen) : null;
    },
  })),
];

/** «No such nick» is an answer; anything else that is not one throws. */
async function profile(deps: FeedDeps, r: Reader, nick: string): Promise<Profile | null> {
  try {
    const url = r.ask(encodeURIComponent(nick));
    return r.read(r.page ? await getText(deps, url, 15_000) : await getJson(deps, url, 15_000), nick);
  } catch (e) {
    if (e instanceof Error && /HTTP (?:400|404)\b/.test(e.message)) return null;
    throw e;
  }
}

const plain = (url: string): string => url.toLowerCase().replace(/^https?:\/\/(?:(?:www|m|mobile)\.)?/, '').replace(/^twitter\.com\//, 'x.com/').replace(/^threads\.net\//, 'threads.com/').replace(/\?(?!id=).*$/, '').replace(/\/@/, '/').replace(/\/+$/, '');

/**
 * The profiles that belong together: one names the other, or both name the same third place. Only these are said to be
 * one person; the rest merely share a nick. The largest such group is returned.
 */
export function oneOwner(all: readonly Profile[]): Set<Profile> {
  const names = all.map((p) => new Set([plain(p.url), ...p.links.map(plain)]));
  let best = new Set<Profile>();
  for (let start = 0; start < all.length; start++) {
    const group = new Set([start]);
    for (let grew = true; grew; ) {
      grew = false;
      for (let i = 0; i < all.length; i++) {
        if (group.has(i) || ![...group].some((g) => [...names[g]!].some((n) => names[i]!.has(n)))) continue;
        group.add(i);
        grew = true;
      }
    }
    if (group.size > 1 && group.size > best.size) best = new Set([...group].map((i) => all[i]!));
  }
  return best;
}

/**
 * Whose contact may be shown. A nick is often shared by strangers, and a stranger's mail must not end up in somebody
 * else's dossier: the profile has to be tied to the others, or be signed with the same name as they are.
 */
export function trusted(all: readonly Profile[], same: ReadonlySet<Profile>): (p: Profile) => boolean {
  const names = all.map((p) => flat(p.name)).filter((n) => /[\p{L}\d]/u.test(n));
  const lead = flat([...same].find((p) => p.name)?.name ?? '') || names.find((n, i) => names.indexOf(n) !== i) || '';
  return (p) => same.has(p) || all.length === 1 || (lead !== '' && flat(p.name) === lead);
}

/** Sites that sell or pile up private data of people: what they hold is not for a dossier. */
const BROKERS = /(?:^|\.)(?:spokeo|whitepages|truepeoplesearch|fastpeoplesearch|beenverified|intelius|radaris|peekyou|pipl|mylife|zabasearch|thatsthem|nuwber|rocketreach|zoominfo|contactout|signalhire|lusha|apollo|idcrawl|webmii|pimeyes|numlookup|truecaller|sync|ancestry|myheritage|geni|findagrave|familysearch)\.[a-z.]+$/i;
const hostIn = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
/** a page found by a nick counts only when a part of its address is the nick: any word can be somebody's nick */
const pathOf = (url: string): string[] => (URL.canParse(url) ? new URL(url).pathname.toLowerCase().split('/').map((s) => s.replace(/^@/, '')) : []);
const flat = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase();

/** Pages of the open search that `fits` takes for the person's own or about him. */
async function mentions(deps: FeedDeps, words: string, fits: (hit: { title: string; url: string; snippet: string }) => boolean): Promise<CaseFact[]> {
  const hits = await webSearch(deps.http, deps.clock, words, 'pl', 12);
  return (hits ?? [])
    .filter((h) => !BROKERS.test(hostIn(h.url)) && fits(h))
    .slice(0, 8)
    .flatMap((h) => fact('web.hit', scrub(h.title), hostIn(h.url), h.url));
}

/** A public figure: only an entry described as a person's work, by the catalogue's own short words. */
async function known(deps: FeedDeps, name: string): Promise<CaseFact[]> {
  const j = obj(await getJson(deps, `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&uselang=en&format=json&limit=5`, 15_000));
  return list(j['search'])
    .filter((e) => flat(str(e['label'])) === flat(name) && str(e['description']) && !/peerage|family name|given name|disambiguation/i.test(str(e['description'])))
    .slice(0, 3)
    .flatMap((e) => fact('person.known', scrub(str(e['description'])), 'Wikidata', `https://www.wikidata.org/wiki/${str(e['id'])}`));
}

/** Researchers keep their own record in ORCID: the name and where they work. */
async function science(deps: FeedDeps, name: string): Promise<CaseFact[]> {
  const words = name.replace(/[^\p{L}\p{M} '-]/gu, '').split(' ');
  const q = `given-names:"${words[0]}" AND family-name:"${words.at(-1)}"`;
  const j = obj(await getJson(deps, `https://pub.orcid.org/v3.0/expanded-search/?q=${encodeURIComponent(q)}&rows=3`, 15_000));
  return list(j['expanded-result']).flatMap((r) => {
    const at = Array.isArray(r['institution-name']) ? (r['institution-name'] as unknown[]).map(str).filter(Boolean).slice(0, 2).join(', ') : '';
    return at ? fact('person.science', `${str(r['given-names'])} ${str(r['family-names'])} · ${at}`, 'ORCID', `https://orcid.org/${str(r['orcid-id'])}`) : [];
  });
}

/** Nicks on GitHub whose owners signed with this very name: each can be looked at, none is said to be the one. */
async function coders(deps: FeedDeps, name: string): Promise<CaseFact[]> {
  const j = obj(await getJson(deps, `https://api.github.com/search/users?q=${encodeURIComponent(`fullname:"${name.replace(/"/g, '')}" type:user`)}&per_page=4`, 15_000));
  return list(j['items']).flatMap((u) => (NICK.test(str(u['login'])) ? fact('person.maybe', str(u['login']), 'GitHub', str(u['html_url']), `@${str(u['login'])}`) : []));
}

/** Profiles in the networks that the open search finds by a name: possible ones, never said to be the one. */
async function socials(deps: FeedDeps, name: string, about: string): Promise<CaseFact[]> {
  const hits = await webSearch(deps.http, deps.clock, `"${name}" ${about} instagram facebook linkedin tiktok`.replace(/ +/g, ' '), 'pl', 15);
  const seen = new Set<string>();
  return (hits ?? []).flatMap((h) => {
    const nick = nickIn(h.url);
    if (!NICK.test(nick) || seen.has(plain(h.url)) || !flat(name).split(' ').every((w) => flat(h.title).includes(w))) return [];
    seen.add(plain(h.url));
    return fact('person.social', scrub(h.title), hostIn(h.url), h.url, `@${nick}`);
  });
}

/** What the person's own site offers to press to write or to call. */
async function ownSite(deps: FeedDeps, url: string): Promise<CaseFact[]> {
  const { res, url: at } = await openPublic(deps.http, url, { 'user-agent': UA, accept: 'text/html' });
  return contactsOnSite(await readCappedText(res, 2_000_000)).flatMap((c) => fact('person.contact', c, hostIn(at), at));
}

export interface PersonFound {
  title: string;
  facts: CaseFact[];
  silent: string[];
}

export async function collectPerson(deps: FeedDeps, asked: AskedPerson): Promise<PersonFound> {
  const silent = new Set<string>();
  const ask = async <T>(name: string, job: () => Promise<T>): Promise<T | null> => {
    try {
      return await job();
    } catch (e) {
      deps.log.info('osint: a source did not answer', { source: name, error: e instanceof Error ? e.message : String(e) });
      silent.add(name);
      return null;
    }
  };

  if ('name' in asked) {
    const [figure, papers, code, pages, nets] = await Promise.all([
      ask('Wikidata', () => known(deps, asked.name)),
      ask('ORCID', () => science(deps, asked.name)),
      ask('GitHub', () => coders(deps, asked.name)),
      ask('search', () => mentions(deps, `"${asked.name}" ${asked.about}`.trim(), (h) => flat(asked.name).split(' ').every((w) => flat(`${h.title} ${h.snippet}`).includes(w)))),
      ask('search', () => socials(deps, asked.name, asked.about)),
    ]);
    return { title: asked.name, facts: [...(figure ?? []), ...(papers ?? []), ...(code ?? []), ...(nets ?? []), ...(pages ?? []).filter((p) => !(nets ?? []).some((n) => n.url === p.url))], silent: [...silent] };
  }

  const { nick } = asked;
  const [found, pages] = await Promise.all([Promise.all(READERS.map((r) => ask(r.source, () => profile(deps, r, nick)))), ask('search', () => mentions(deps, `"${nick}"`, (h) => pathOf(h.url).includes(nick.toLowerCase())))]);
  const all = found.filter((p): p is Profile => p !== null);
  const same = oneOwner(all);
  const sure = trusted(all, same);
  // those that point at each other first: they are the person, the others only bear the nick
  const facts: CaseFact[] = [...all].sort((a, b) => Number(same.has(b)) - Number(same.has(a))).flatMap((p) => [
    ...fact(same.has(p) ? 'person.linked' : 'person.profile', [p.name || `@${nick}`, p.since && p.since.slice(0, 4)].filter(Boolean).join(' · '), p.source, p.url),
    ...fact('person.work', p.work, p.source, p.url),
    ...fact('person.says', p.says, p.source, p.url),
    ...(sure(p) ? p.contacts : []).flatMap((c) => fact('person.contact', c, p.source, p.url)),
  ]);
  const seen = new Set(all.map((p) => plain(p.url)));
  for (const p of all)
    for (const link of p.links) {
      if (seen.has(plain(link))) continue;
      seen.add(plain(link));
      const host = hostIn(link);
      facts.push(...fact('person.link', plain(link), p.source, link, host && !PROFILE_HOSTS.includes(host) ? host : ''));
    }
  // a site of the person's own: only one that a profile names, and never a network
  const sites = [...new Set(all.filter(sure).flatMap((p) => p.links))].filter((l) => !PROFILE_HOSTS.includes(hostIn(l)) && !nickIn(l) && new URL(l).pathname.length <= 1).slice(0, 2);
  for (const found of await Promise.all(sites.map((l) => ask(hostIn(l), () => ownSite(deps, l))))) facts.push(...(found ?? []));
  const pageSeen = new Set(all.map((p) => plain(p.url)));
  facts.push(...(pages ?? []).filter((p) => !pageSeen.has(plain(p.url))));
  const named = [...same, ...all].find((p) => p.name)?.name;
  return { title: same.size && named ? `${named} (@${nick})` : `@${nick}`, facts, silent: [...silent] };
}
