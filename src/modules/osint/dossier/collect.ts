import type { Platform } from '@main/core/context';
import type { Resolve } from '@main/web/public-address';
import { webSearch } from '@main/web/search';
import type { CaseFact } from '../contract';
import type { FeedDeps } from '../feeds/common';
import type { Places } from '../places';
import { readSite } from './page';
import { registrable, type Asked } from './recognise';
import { archive, certificates, domain, entities, host, krs, names, vat } from './registers';

export interface Collected {
  title: string;
  facts: CaseFact[];
  silent: string[];
  lon: number | null;
  lat: number | null;
}

/** Where our own base is asked: the owner's leads, orders and offers. */
export type OwnLook = (words: string[]) => CaseFact[];

export interface CollectDeps {
  http: FeedDeps;
  places: Places;
  own: OwnLook;
  /** tests give their own names → addresses */
  resolve?: Resolve;
  /** the hidden browser window, for a site that answers only a browser */
  sight?: Platform['lookAtSite'];
}

/** the VAT register has two prefixes of its own */
const COUNTRY_OF: Record<string, string> = { EL: 'GR', XI: 'GB' };

/** The site is there and refuses a program: that is not a dead site. */
const GUARDED = /HTTP (?:401|403|405|406|429|503)\b/;
const PL_COMPANIES = /, PL · KRS /;

/** Looks in every register at once. One that does not answer goes to `silent`, and the rest of the dossier stands. */
export async function collect(deps: CollectDeps, asked: Asked): Promise<Collected> {
  const silent = new Set<string>();
  const facts: CaseFact[] = [];
  const ask = async <T>(name: string, job: () => Promise<T>): Promise<T | null> => {
    try {
      return await job();
    } catch (e) {
      deps.http.log.info('osint: a source did not answer', { source: name, error: e instanceof Error ? e.message : String(e) });
      const refused = e instanceof Error && name === 'site' && GUARDED.test(e.message);
      if (refused && asked.kind === 'site') facts.push({ key: 'site.guarded', value: asked.host, source: 'HTTP', url: `https://${asked.host}/` });
      else silent.add(name);
      return null;
    }
  };
  const value = (key: string) => facts.find((f) => f.key === key)?.value ?? '';
  let address = '';
  let country = '';

  const company = async (number: { krs?: string; vat?: { country: string; number: string } }) => {
    let tax = number.vat;
    if (number.krs) {
      const got = await ask('krs', () => krs(deps.http, number.krs!));
      facts.push(...(got?.facts ?? []));
      address = got?.address ?? '';
      country = 'PL';
      if (!tax && got?.nip) tax = { country: 'PL', number: got.nip };
    }
    if (tax) {
      const got = await ask('vies', () => vat(deps.http, tax.country, tax.number));
      facts.push(...(got?.facts ?? []));
      address ||= got?.address ?? '';
      country ||= COUNTRY_OF[tax.country] ?? tax.country;
    }
  };

  /** Firms with this name. When only one living Polish firm bears it, its register is read too; of two none is guessed. */
  const named = async (name: string) => {
    const found = (await ask('gleif', () => entities(deps.http, name))) ?? [];
    facts.push(...found);
    const polish = found.filter((f) => f.key === 'name.entity' && PL_COMPANIES.test(f.value));
    if (polish.length === 1) await company({ krs: polish[0]!.look!.slice(4) });
  };

  if (asked.kind === 'site') {
    const { root, platform } = registrable(asked.host);
    const [site, whois, kept, dns, certs] = await Promise.all([
      ask('site', () => readSite(deps.http, asked.host, { ...(deps.resolve ? { resolve: deps.resolve } : {}), ...(deps.sight ? { sight: deps.sight } : {}) })),
      platform ? null : ask('rdap', () => domain(deps.http, root)),
      ask('archive', () => archive(deps.http, asked.host)),
      ask('dns', async () => {
        const found = await names(deps.http, asked.host);
        const place = found.ip ? await ask('hosting', () => host(deps.http, found.ip)) : null;
        return [...found.facts, ...(place?.facts ?? [])];
      }),
      platform ? null : ask('certs', () => certificates(deps.http, root)),
    ]);
    const src = asked.host;
    const say = (key: string, v: string) => (v ? [{ key, value: v.slice(0, 600), source: src, url: site!.url }] : []);
    if (site) {
      facts.push(
        ...say('site.title', site.title),
        ...say('site.url', site.url),
        ...say('site.number', [...site.nip.map((n) => `NIP ${n}`), ...site.krs.map((n) => `KRS ${n}`), ...site.vat].join(', ')),
        ...say('site.mail', site.mails.join(', ')),
        ...say('site.social', site.social.join(', ')),
        ...say('site.tech', site.tech.join(', ')),
      );
    }
    if (platform) facts.push({ key: 'domain.platform', value: platform, source: 'DNS', url: '' });
    facts.push(...(whois ?? []), ...(kept ?? []), ...(dns ?? []), ...(certs ?? []));
    const foreign = site?.vat.map((v) => ({ country: v.slice(0, 2), number: v.slice(2) }))[0];
    if (site?.krs[0] || site?.nip[0] || foreign) {
      await company({ ...(site.krs[0] ? { krs: site.krs[0] } : {}), ...(site.nip[0] ? { vat: { country: 'PL', number: site.nip[0] } } : foreign ? { vat: foreign } : {}) });
    }
    // a site that does not name its firm: the owner of the domain may be one
    if (!value('company.name') && !value('vat.name') && value('domain.owner')) await named(value('domain.owner'));
  } else if (asked.kind === 'company') {
    await company('krs' in asked ? { krs: asked.krs } : { vat: asked.vat });
  } else {
    await named(asked.name);
  }

  const name = value('company.name') || value('vat.name') || (asked.kind === 'name' ? asked.name : '');
  if (asked.kind !== 'site' && name) {
    // «firma» keeps the search on businesses: people are not what this section looks for
    const hits = await ask('search', () => webSearch(deps.http.http, deps.http.clock, `${name} firma`, 'pl', 6));
    facts.push(...(hits ?? []).map((h) => ({ key: 'web.hit', value: h.title.slice(0, 200), source: hostName(h.url), url: h.url, ...(bearsName(hostName(h.url), name) ? { look: hostName(h.url) } : {}) })));
  }

  facts.push(...deps.own([asked.kind === 'site' ? registrable(asked.host).root : '', name].filter((w) => w.length > 3)));
  const place = address ? await ask('map', () => deps.places.locate(address, country)) : null;
  return {
    title: name || value('site.title') || (asked.kind === 'site' ? asked.host : asked.kind === 'name' ? asked.name : 'krs' in asked ? `KRS ${asked.krs}` : `${asked.vat.country}${asked.vat.number}`),
    facts,
    silent: [...silent],
    lon: place?.lon ?? null,
    lat: place?.lat ?? null,
  };
}

/** «stolarnia.example» for «Stolarnia sp. z o.o.»: the firm's own site, not a catalogue that writes about it. */
function bearsName(host: string, name: string): boolean {
  const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/ł/g, 'l').replace(/[^a-z0-9]/g, '');
  const label = plain(registrable(host).root.split('.')[0] ?? '');
  return label.length > 3 && plain(name).includes(label);
}

function hostName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
