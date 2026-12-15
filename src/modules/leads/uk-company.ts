/**
 * The UK allows a first business e-mail without consent only to «corporate subscribers» (PECR): limited companies and
 * PLCs, not sole traders or partnerships. A UK company must show its registered name and number on its website
 * (Companies Act), so the number is read from the page and confirmed with Companies House (free key, Basic auth with
 * the key as the user name, 600 requests per 5 minutes). No number on the site = not proven a company = no letter.
 */
import type { HttpFetch } from '@main/core/context';

export interface UkCompany {
  number: string;
  name: string;
  /** ltd, plc, llp, … as Companies House writes it */
  type: string;
  status: string;
}

/** Company types whose e-mail is a corporate subscriber's (LLPs are corporate bodies too). */
const CORPORATE = /^(ltd|plc|llp|private-limited-guarant-nsc|private-limited-guarant-nsc-limited-exemption|private-unlimited|old-public-company)$/;

/** The company number a page shows: «Company No. 01234567», «Registered in England no SC123456», «Reg. number: NI012345». */
export function companyNumberIn(html: string): string | null {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const m = /(?:company|registration|registered|reg\.?)\s*(?:no\.?|number|num\.?|#)?\s*[:.]?\s*(?:in\s+(?:england(?:\s+(?:and|&)\s+wales)?|scotland|northern ireland|wales)\s*(?:no\.?|number|with\s+(?:company\s+)?(?:no\.?|number))?\s*[:.]?\s*)?((?:SC|NI|OC|SO|NC|R0)?\d{6,8})\b/i.exec(text);
  if (!m) return null;
  const raw = m[1]!.toUpperCase();
  // Companies House numbers are 8 characters: digits are left-padded with zeros
  return /^\d+$/.test(raw) ? raw.padStart(8, '0') : raw.replace(/^([A-Z]{2})(\d+)$/, (_, p: string, d: string) => p + d.padStart(6, '0'));
}

/** The company record, or null when the number is unknown. Throws on a refusal (no key, quota) so the caller can retry later. */
export async function lookupUkCompany(http: HttpFetch, key: string, number: string): Promise<UkCompany | null> {
  const res = await http(`https://api.company-information.service.gov.uk/company/${encodeURIComponent(number)}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Companies House answered ${res.status}`);
  const j = (await res.json()) as { company_number?: string; company_name?: string; type?: string; company_status?: string };
  return { number: j.company_number ?? number, name: j.company_name ?? '', type: j.type ?? '', status: j.company_status ?? '' };
}

/** May we write to this UK business: an active limited company (or PLC/LLP). */
export const isCorporate = (c: UkCompany | null): boolean => !!c && c.status === 'active' && CORPORATE.test(c.type);
