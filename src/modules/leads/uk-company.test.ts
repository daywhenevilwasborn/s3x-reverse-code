import { describe, expect, it } from 'vitest';
import { companyNumberIn, isCorporate, lookupUkCompany } from './uk-company';

describe('UK: only limited companies get a letter (2026-11-05)', () => {
  it('reads the company number a UK site must show', () => {
    expect(companyNumberIn('<footer>Smith Barbers Ltd. Registered in England and Wales No. 1234567</footer>')).toBe('01234567');
    expect(companyNumberIn('<p>Company number: SC123456</p>')).toBe('SC123456');
    expect(companyNumberIn('<p>Reg. No: NI612345</p>')).toBe('NI612345');
    expect(companyNumberIn('<p>Call us on 0161 496 0000</p>')).toBeNull();
  });

  it('asks Companies House with the key as the user name and accepts only an active Ltd/PLC/LLP', async () => {
    let auth = '';
    const http = async (url: string, init?: RequestInit) => {
      auth = String((init?.headers as Record<string, string> | undefined)?.['Authorization']);
      if (url.endsWith('/00000000')) return new Response('', { status: 404 });
      return Response.json({ company_number: '01234567', company_name: 'SMITH BARBERS LTD', type: 'ltd', company_status: 'active' });
    };
    const c = await lookupUkCompany(http, 'k3y', '01234567');
    expect(auth).toBe(`Basic ${Buffer.from('k3y:').toString('base64')}`);
    expect(isCorporate(c)).toBe(true);
    expect(await lookupUkCompany(http, 'k3y', '00000000')).toBeNull();
    expect(isCorporate({ number: '1', name: 'x', type: 'ltd', status: 'dissolved' })).toBe(false);
    expect(isCorporate({ number: '1', name: 'x', type: 'limited-partnership', status: 'active' })).toBe(false);
  });
});
