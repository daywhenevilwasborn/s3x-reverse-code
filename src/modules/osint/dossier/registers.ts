import type { CaseFact } from '../contract';
import { getJson, isoOf, str, type FeedDeps } from '../feeds/common';

/** The open registers a dossier reads. Each reader gives facts, or throws when its register did not answer. */

const day = (v: unknown): string => isoOf(v)?.slice(0, 10) ?? '';
const fact = (key: string, value: string | number, source: string, url: string): CaseFact[] => (value === '' ? [] : [{ key, value: String(value).slice(0, 600), source, url }]);

/** A domain's owner is shown only when it is plainly a company: a private person's name is nobody's business here. */
const COMPANY_FORM = /\b(?:sp\.?|sp[oó][lł]ka|s\.?a\.?|s\.?c\.?|gmbh|ag|kg|ug|ltd|limited|llc|inc|corp|corporation|company|b\.?v\.?|oy|ab|a\/s|sarl|sas|srl|spa|foundation|fundacja|stowarzyszenie)(?:[\s.,)]|$)/i;

interface RdapEntity {
  roles?: string[];
  vcardArray?: [string, [string, unknown, string, unknown][]];
  entities?: RdapEntity[];
}
const nameIn = (e: RdapEntity | undefined): string => {
  const card = e?.vcardArray?.[1] ?? [];
  const get = (key: string) => str(card.find((row) => row[0] === key)?.[3]);
  return get('org') || get('fn');
};

export function parseDomain(j: unknown, host: string): CaseFact[] {
  const d = j as { events?: { eventAction?: string; eventDate?: string }[]; entities?: RdapEntity[]; nameservers?: { ldhName?: string }[] };
  const on = (action: string) => day(d.events?.find((e) => e.eventAction === action)?.eventDate);
  const who = (role: string) => nameIn(d.entities?.find((e) => e.roles?.includes(role)));
  const owner = who('registrant');
  const url = `https://rdap.org/domain/${host}`;
  return [
    ...fact('domain.created', on('registration'), 'RDAP', url),
    ...fact('domain.expires', on('expiration'), 'RDAP', url),
    ...fact('domain.changed', on('last changed'), 'RDAP', url),
    ...fact('domain.registrar', who('registrar'), 'RDAP', url),
    ...fact('domain.owner', COMPANY_FORM.test(owner) && !/redact|privacy|proxy|whoisguard/i.test(owner) ? owner : '', 'RDAP', url),
    ...fact('dns.servers', (d.nameservers ?? []).map((n) => str(n.ldhName).toLowerCase()).filter(Boolean).slice(0, 4).join(', '), 'RDAP', url),
  ];
}

export const domain = async (deps: FeedDeps, host: string): Promise<CaseFact[]> => parseDomain(await getJson(deps, `https://rdap.org/domain/${encodeURIComponent(host)}`, 15_000), host);

/** The first and the last picture of the site in the web archive. */
export async function archive(deps: FeedDeps, host: string): Promise<CaseFact[]> {
  // later pictures of a site often begin with a redirect to its language: that is a picture too
  const ask = async (limit: 1 | -1, status: string) => {
    const j = await getJson(deps, `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(host)}&output=json&fl=timestamp&filter=statuscode:${status}&limit=${limit}`, 25_000);
    const stamp = str((j as string[][])[1]?.[0]);
    return /^\d{14}$/.test(stamp) ? stamp : '';
  };
  const [first, last] = await Promise.all([ask(1, '200'), ask(-1, '[23]..')]);
  const read = (s: string) => (s ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : '');
  const at = (s: string) => `https://web.archive.org/web/${s}/${host}`;
  if (!first) return fact('archive.none', '—', 'Wayback Machine', `https://web.archive.org/web/*/${host}`);
  return [...fact('archive.first', read(first), 'Wayback Machine', at(first)), ...fact('archive.last', read(last), 'Wayback Machine', at(last))];
}

/** Who carries the firm's letters, by the name of the mail server. */
const MAIL: [RegExp, string][] = [
  [/google|googlemail/i, 'Google Workspace'],
  [/outlook|office365|microsoft/i, 'Microsoft 365'],
  [/zoho/i, 'Zoho'],
  [/protonmail|proton\.me/i, 'Proton'],
  [/home\.pl/i, 'bellamyco.pl'],
  [/ovh/i, 'OVH'],
  [/cyberfolks|cyber-folks|linuxpl/i, 'cyber_Folks'],
  [/seohost/i, 'SEOHOST'],
  [/lh\.pl/i, 'LH.pl'],
  [/nazwa\.pl/i, 'nazwa.pl'],
  [/yandex/i, 'Yandex'],
  [/cloudflare/i, 'Cloudflare'],
  [/trendmicro/i, 'Trend Micro'],
  [/proofpoint|pphosted/i, 'Proofpoint'],
  [/mimecast/i, 'Mimecast'],
  [/barracuda/i, 'Barracuda'],
];

/** the resolver's word for «there is no such name» */
const NO_NAME = 3;

export async function names(deps: FeedDeps, host: string): Promise<{ facts: CaseFact[]; ip: string }> {
  let absent = false;
  const ask = async (name: string, type: string): Promise<string[]> => {
    const res = await deps.http(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`cloudflare-dns.com: HTTP ${res.status}`);
    const j = (await res.json()) as { Status?: number; Answer?: { data?: string }[] };
    if (type === 'A' && j.Status === NO_NAME) absent = true;
    return j.Answer?.map((a) => str(a.data).replace(/^"|"$/g, '').replace(/" "/g, '')) ?? [];
  };
  const [a, mx, txt, dmarc] = await Promise.all([ask(host, 'A'), ask(host, 'MX'), ask(host, 'TXT'), ask(`_dmarc.${host}`, 'TXT')]);
  if (absent) return { ip: '', facts: fact('dns.absent', host, 'DNS', `https://dns.google/query?name=${host}`) };
  const servers = mx.map((m) => m.replace(/^\d+\s+/, '').replace(/\.$/, '')).filter(Boolean);
  const carrier = MAIL.find(([re]) => servers.some((s) => re.test(s)))?.[1];
  const spf = txt.find((t) => /^v=spf1/i.test(t));
  const rule = dmarc.find((t) => /^v=DMARC1/i.test(t));
  const url = `https://dns.google/query?name=${host}&type=MX`;
  return {
    ip: a.find((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x)) ?? '',
    facts: [
      ...fact(servers.length ? 'mail.server' : 'mail.none', servers.length ? [carrier, servers[0]].filter(Boolean).join(' · ') : '—', 'DNS', url),
      ...fact('mail.guard', [spf && 'SPF', rule && `DMARC ${/p=(\w+)/i.exec(rule)?.[1] ?? ''}`.trim()].filter(Boolean).join(', ') || '—', 'DNS', url),
    ],
  };
}

export async function host(deps: FeedDeps, ip: string): Promise<{ facts: CaseFact[]; lon: number | null; lat: number | null }> {
  const j = (await getJson(deps, `https://ipwho.is/${ip}`, 12_000)) as { success?: boolean; city?: string; country?: string; country_code?: string; latitude?: number; longitude?: number; connection?: { org?: string; isp?: string } };
  if (!j.success) throw new Error('ipwho.is: no answer for the address');
  const url = `https://ipwho.is/${ip}`;
  const org = str(j.connection?.org) || str(j.connection?.isp);
  // behind these names the real computer is hidden: the place of the address is the place of the shield
  const shield = /cloudflare|fastly|akamai|sucuri|incapsula|cloudfront/i.test(org);
  return {
    facts: [...fact('host.ip', ip, 'ipwho.is', url), ...fact('host.org', org, 'ipwho.is', url), ...fact(shield ? 'host.shield' : 'host.place', shield ? org : [str(j.city), str(j.country)].filter(Boolean).join(', '), 'ipwho.is', url)],
    lon: shield ? null : (j.longitude ?? null),
    lat: shield ? null : (j.latitude ?? null),
  };
}

/** Every name the firm ever took a certificate for that is still valid: its shop, its panel, its test site. */
export async function certificates(deps: FeedDeps, host: string): Promise<CaseFact[]> {
  const j = await getJson(deps, `https://api.certspotter.com/v1/issuances?domain=${encodeURIComponent(host)}&include_subdomains=true&expand=dns_names`, 20_000);
  const all = new Set((Array.isArray(j) ? (j as { dns_names?: string[] }[]) : []).flatMap((c) => c.dns_names ?? []).filter((n) => n.endsWith(host)).map((n) => n.replace(/^\*\./, '')));
  all.delete(host);
  all.delete(`www.${host}`);
  const list = [...all].sort((a, b) => a.length - b.length);
  return fact('cert.names', list.length ? `${list.slice(0, 14).join(', ')}${list.length > 14 ? ` +${list.length - 14}` : ''}` : '', 'Cert Spotter', `https://crt.sh/?q=${host}`);
}

type Json = Record<string, unknown>;
const at = (o: unknown, ...path: (string | number)[]): unknown => path.reduce<unknown>((v, key) => (v && typeof v === 'object' ? (v as Json)[key] : undefined), o);
/** «02.09.2016» → 2016-09-02 */
const plDay = (v: unknown): string => str(v).replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, '$3-$2-$1');

/** The register writes in capitals; names read better with one capital a word, and the forms of companies short. */
export function calm(s: string): string {
  return s
    .replace(/SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ/gi, 'sp. z o.o.')
    .replace(/SPÓŁKA KOMANDYTOWA/gi, 'sp. k.')
    .replace(/SPÓŁKA AKCYJNA/gi, 'S.A.')
    .replace(/\bSP\. Z O\.O\./gi, 'sp. z o.o.')
    .split(' ')
    .map((w) => (/^(?:UL|AL|PL|OS)\.$/.test(w) ? w.toLowerCase() : /^[\p{Lu}\d"„”'.-]{4,}$/u.test(w) && !/\d|\..+\./.test(w) ? w[0]! + w.slice(1).toLowerCase() : w))
    .join(' ');
}

/** An extract of the Polish court register. People are masked in it by the state, and only firms are read among the owners. */
export function parseKrs(j: unknown, number: string): { facts: CaseFact[]; address: string; nip: string } {
  const doc = at(j, 'odpis');
  const one = at(doc, 'dane', 'dzial1');
  const url = 'https://wyszukiwarka-krs.ms.gov.pl';
  const adr = at(one, 'siedzibaIAdres', 'adres') as Json | undefined;
  const city = calm(str(adr?.['miejscowosc']));
  const house = [str(adr?.['nrDomu']), str(adr?.['nrLokalu'])].filter(Boolean).join('/');
  // a village has no streets: its houses are numbered under its own name, and the postcode goes with its post office
  const road = calm(str(adr?.['ulica']));
  const street = `${road || city} ${house}`.trim();
  const address = [street, `${str(adr?.['kodPocztowy'])} ${road ? city : calm(str(adr?.['poczta'])) || city}`.trim()].filter(Boolean).join(', ');
  const capital = at(one, 'kapital', 'wysokoscKapitaluZakladowego') as Json | undefined;
  const main = at(doc, 'dane', 'dzial3', 'przedmiotDzialalnosci', 'przedmiotPrzewazajacejDzialalnosci', 0) as Json | undefined;
  const reports = at(doc, 'dane', 'dzial3', 'wzmiankiOZlozonychDokumentach', 'wzmiankaOZlozeniuRocznegoSprawozdaniaFinansowego');
  const years = (Array.isArray(reports) ? reports : []).map((r) => plDay(at(r, 'dataZlozenia'))).filter((d) => /^\d{4}-/.test(d)).sort();
  const owners = (at(one, 'wspolnicySpzoo') as Json[] | undefined)?.map?.((o) => calm(str(o['nazwa']))).filter(Boolean) ?? [];
  const six = Object.keys((at(doc, 'dane', 'dzial6') as Json | undefined) ?? {});
  const trouble = [...six.filter((k) => /likwidacj|upadlosc|rozwiazanie|restrukturyz/i.test(k)), ...Object.keys((at(doc, 'dane', 'dzial4') as Json | undefined) ?? {})];
  const nip = str(at(one, 'danePodmiotu', 'identyfikatory', 'nip'));
  const src = 'KRS';
  return {
    address,
    nip,
    facts: [
      ...fact('company.name', calm(str(at(one, 'danePodmiotu', 'nazwa'))), src, url),
      ...fact('company.krs', number, src, url),
      ...fact('company.nip', nip, src, url),
      ...fact('company.address', address, src, url),
      ...fact('company.since', plDay(at(doc, 'naglowekA', 'dataRejestracjiWKRS')), src, url),
      ...fact('company.capital', capital ? `${str(capital['wartosc']).replace(/,00$/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ${str(capital['waluta'])}` : '', src, url),
      ...fact('company.activity', main ? `${str(main['opis']).toLowerCase()} (${[main['kodDzial'], main['kodKlasa'], main['kodPodklasa']].map(str).filter(Boolean).join('.')})` : '', src, url),
      ...fact('company.owners', owners.slice(0, 4).join(', '), src, url),
      ...fact('company.report', years.at(-1) ?? '', src, url),
      ...fact('company.changed', plDay(at(doc, 'naglowekA', 'dataOstatniegoWpisu')), src, url),
      ...fact('company.trouble', trouble.join(', '), src, url),
    ],
  };
}

/** Entrepreneurs first (P), then foundations and associations (S). */
export async function krs(deps: FeedDeps, number: string): Promise<{ facts: CaseFact[]; address: string; nip: string }> {
  for (const register of ['P', 'S']) {
    const res = await deps.http(`https://api-krs.ms.gov.pl/api/krs/OdpisAktualny/${number}?rejestr=${register}&format=json`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (res.ok) return parseKrs(await res.json(), number);
    if (res.status !== 404) throw new Error(`api-krs.ms.gov.pl: HTTP ${res.status}`);
  }
  return { facts: fact('company.absent', number, 'KRS', 'https://wyszukiwarka-krs.ms.gov.pl'), address: '', nip: '' };
}

export async function vat(deps: FeedDeps, country: string, number: string): Promise<{ facts: CaseFact[]; address: string }> {
  const j = (await getJson(deps, `https://ec.europa.eu/taxation_customs/vies/rest-api/ms/${country}/vat/${number}`, 20_000)) as { isValid?: boolean; userError?: string; name?: string; address?: string };
  // the member state's computer can be down: that is no answer, not a «no»
  if (j.isValid !== true && j.userError !== 'INVALID') throw new Error(`VIES: ${str(j.userError) || 'no answer'}`);
  const url = 'https://ec.europa.eu/taxation_customs/vies/';
  const clean = (v: unknown) => str(v).replace(/^-+$/, '').replace(/\s*\n\s*/g, ', ');
  const address = calm(clean(j.address));
  return {
    address,
    facts: [
      ...fact(j.isValid ? 'vat.active' : 'vat.inactive', `${country}${number}`, 'VIES', url),
      ...fact('vat.name', calm(clean(j.name)), 'VIES', url),
      ...fact('vat.address', address, 'VIES', url),
    ],
  };
}

/** the court register of Polish firms, as the identifier register names it */
const KRS_AUTHORITY = 'RA000484';

/** Companies of the world with this name, from the register of legal entity identifiers; a Polish one with its KRS number. */
export async function entities(deps: FeedDeps, name: string): Promise<CaseFact[]> {
  const j = (await getJson(deps, `https://api.gleif.org/api/v1/lei-records?filter%5Bentity.names%5D=${encodeURIComponent(name)}&page%5Bsize%5D=5`, 20_000)) as { data?: { id?: string; attributes?: { entity?: Json } }[] };
  return (j.data ?? []).flatMap((r) => {
    const e = r.attributes?.entity;
    const number = str(e?.['registeredAs']);
    const krs = str(at(e, 'registeredAt', 'id')) === KRS_AUTHORITY && /^\d{10}$/.test(number) ? `KRS ${number}` : '';
    const line = [calm(str(at(e, 'legalName', 'name'))), [calm(str(at(e, 'legalAddress', 'city'))), str(at(e, 'legalAddress', 'country'))].filter(Boolean).join(', '), krs].filter(Boolean).join(' · ');
    const gone = str(e?.['status']) === 'INACTIVE';
    return fact(gone ? 'name.closed' : 'name.entity', line, 'GLEIF', `https://search.gleif.org/#/record/${str(r.id)}`).map((f) => (krs ? { ...f, look: krs } : f));
  });
}
