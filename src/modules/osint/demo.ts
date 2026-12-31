import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import type { CaseFact } from './contract';
import { judge } from './dossier/judge';

/** The demo order (gigs/demo.ts) whose firm was checked already. */
const CHECKED = { url: 'https://orders.example.com/2', title: 'Sklep internetowy dla stolarni', site: 'stolarnia-debina.example' };

/** Three made-up firms: a sound one, a week-old shop, and one the register knows to be in trouble. */
export function seedOsintDemo(ctx: AppContext): void {
  const now = ctx.clock.now().getTime();
  const day = (ago: number) => new Date(now - ago * 86_400_000).toISOString().slice(0, 10);
  const f = (key: string, value: string, source: string): CaseFact => ({ key, value, source, url: '' });
  const rows: [string, string, string, number | null, number | null, CaseFact[], string[]][] = [
    ['site', 'stolarnia-debina.example', 'Stolarnia Dębina sp. z o.o.', 16.92, 52.4, [
      f('site.title', 'Meble na wymiar · Stolarnia Dębina', 'stolarnia-debina.example'),
      f('site.url', 'https://stolarnia-debina.example/', 'stolarnia-debina.example'),
      f('site.number', 'KRS 0000000001', 'stolarnia-debina.example'),
      f('site.mail', 'biuro@stolarnia-debina.example', 'stolarnia-debina.example'),
      f('site.tech', 'WordPress, WooCommerce', 'stolarnia-debina.example'),
      f('domain.created', day(4100), 'RDAP'),
      f('domain.expires', day(-210), 'RDAP'),
      f('archive.first', day(4020), 'Wayback Machine'),
      f('mail.server', 'Google Workspace', 'DNS'),
      f('mail.guard', 'SPF, DMARC none', 'DNS'),
      f('host.org', 'Example Hosting', 'ipwho.is'),
      f('company.name', 'Stolarnia Dębina sp. z o.o.', 'KRS'),
      f('company.since', day(3900), 'KRS'),
      f('company.capital', '50 000 PLN', 'KRS'),
      f('company.report', day(190), 'KRS'),
      f('vat.active', 'PL0000000001', 'VIES'),
    ], []],
    ['site', 'super-okazje24.example', 'Super Okazje 24', null, null, [
      f('site.title', 'Super Okazje 24', 'super-okazje24.example'),
      f('site.url', 'https://super-okazje24.example/', 'super-okazje24.example'),
      f('domain.created', day(23), 'RDAP'),
      f('mail.none', '—', 'DNS'),
    ], ['archive']],
    ['company', 'KRS 0000000002', 'Budexpol Demo sp. z o.o.', 19.02, 50.26, [
      f('company.name', 'Budexpol Demo sp. z o.o.', 'KRS'),
      f('company.since', day(2600), 'KRS'),
      f('company.report', day(1500), 'KRS'),
      f('company.trouble', 'likwidacja', 'KRS'),
      f('vat.inactive', 'PL0000000002', 'VIES'),
    ], []],
  ];
  const insert = ctx.db.prepare('INSERT OR IGNORE INTO osint_cases (kind, subject, title, lon, lat, facts, flags, silent, created_at, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const [kind, subject, title, lon, lat, facts, silent] of rows) {
    const at = nowIso(ctx.clock);
    const info = insert.run(kind, subject, title, lon, lat, JSON.stringify(facts), JSON.stringify(judge(facts, silent, ctx.clock.now())), JSON.stringify(silent), at, at);
    if (info.changes === 0) continue;
    ctx.demo.track('osint_cases', Number(info.lastInsertRowid));
    if (subject === CHECKED.site) ctx.db.prepare('INSERT OR IGNORE INTO osint_checks (url, title, case_id, checked_at) VALUES (?, ?, ?, ?)').run(CHECKED.url, CHECKED.title, Number(info.lastInsertRowid), at);
  }
}
