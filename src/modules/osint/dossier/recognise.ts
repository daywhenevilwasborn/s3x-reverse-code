import type { CaseKind } from '../contract';

/** What the owner typed: an address of a site, a number from a register, or a name to look for. */
export type Asked =
  | { kind: 'site'; host: string }
  | { kind: 'company'; krs: string }
  | { kind: 'company'; vat: { country: string; number: string } }
  | { kind: 'name'; name: string };

/** The control digit of a Polish tax number (NIP). */
export function validNip(nip: string): boolean {
  if (!/^\d{10}$/.test(nip)) return false;
  const sum = [6, 5, 7, 2, 3, 4, 5, 6, 7].reduce((s, w, i) => s + w * Number(nip[i]), 0) % 11;
  return sum === Number(nip[9]);
}

/** The member states the VAT register (VIES) answers for, with the shape of their numbers. */
const VAT = /^(AT|BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|XI)([0-9A-Z]{8,12})$/;

export function vatOf(raw: string): { country: string; number: string } | null {
  const m = VAT.exec(raw.toUpperCase().replace(/[\s.-]/g, ''));
  if (!m || !/\d{5}/.test(m[2]!)) return null;
  return m[1] === 'PL' && !validNip(m[2]!) ? null : { country: m[1]!, number: m[2]! };
}

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;

/** The host of an address or of a bare «birchallco.pl»; Cyrillic and accented names come out in their ASCII form. */
export function hostOf(raw: string): string | null {
  const text = raw.trim();
  if (/\s/.test(text) || !text.includes('.') || text.includes('@')) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
    return HOST.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** Builders and shops that give every client a name under their own: the register would speak of the builder. */
const PLATFORMS = ['pages.dev', 'workers.dev', 'vercel.app', 'netlify.app', 'github.io', 'gitlab.io', 'web.app', 'firebaseapp.com', 'herokuapp.com', 'myshopify.com', 'wixsite.com', 'wordpress.com', 'blogspot.com', 'webflow.io', 'framer.website', 'framer.app', 'lovable.app', 'carrd.co', 'tilda.ws', 'shoparena.pl', 'business.site'];
/** Second-level endings under a country's own: «firma.com.pl» is one name of three parts, «sklep.birchallco.pl» is not. */
const SECOND = /^(?:com|co|net|org|edu|gov|gob|ac|or|ne|info|biz|mil|art|sklep|shop|waw|warszawa|wroclaw|wroc|krakow|poznan|lodz|gda|gdansk|gdynia|szczecin|katowice|lublin|bialystok|rzeszow|opole|kielce|olsztyn|torun|bydgoszcz|slask|mazowsze|malopolska|pomorze)$/;

/** The part of a host that is bought in a register, and the platform when the name is only lent by one. */
export function registrable(host: string): { root: string; platform: string } {
  const platform = PLATFORMS.find((p) => host.endsWith(`.${p}`));
  if (platform) return { root: host, platform };
  const parts = host.split('.');
  const deep = parts.length > 2 && parts.at(-1)!.length === 2 && SECOND.test(parts.at(-2)!);
  return { root: parts.slice(deep ? -3 : -2).join('.'), platform: '' };
}

export function recognise(raw: string): Asked {
  const text = raw.trim().replace(/\s+/g, ' ');
  const host = hostOf(text);
  if (host) return { kind: 'site', host };
  const named = /^(krs|nip|vat)[\s:.#№-]*(.+)$/i.exec(text);
  const word = named?.[1]?.toLowerCase();
  const digits = (named?.[2] ?? text).replace(/[\s-]/g, '');
  if (/^\d{10}$/.test(digits)) {
    // a register number starts with zeros, a tax number never does
    if (word === 'krs' || (word === undefined && digits.startsWith('0'))) return { kind: 'company', krs: digits };
    if (validNip(digits)) return { kind: 'company', vat: { country: 'PL', number: digits } };
  }
  const vat = vatOf(named?.[2] ?? text);
  if (vat) return { kind: 'company', vat };
  return { kind: 'name', name: text };
}

/** One spelling per subject, so the same firm asked twice is the same case. */
export function subjectOf(asked: Asked): { kind: CaseKind; subject: string } {
  if (asked.kind === 'site') return { kind: 'site', subject: asked.host };
  if (asked.kind === 'name') return { kind: 'name', subject: asked.name };
  return { kind: 'company', subject: 'krs' in asked ? `KRS ${asked.krs}` : `${asked.vat.country}${asked.vat.number}` };
}
