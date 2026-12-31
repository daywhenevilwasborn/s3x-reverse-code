import type { AppContext } from '@main/core/context';

/**
 * Made-up orders and vacancies: a client who left his site, one whose firm was checked already (osint/demo.ts), a
 * nickname with nothing to check, a vacancy of which only the firm's name is known, and an order that suits us.
 */
export function seedGigsDemo(ctx: AppContext): void {
  const now = ctx.clock.now().getTime();
  const at = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  const rows: [ext: string, source: string, title: string, company: string, budget: string, summary: string, kind: string, score: number, hours: number, offers: number | null][] = [
    ['1', 'useme', 'Nowa strona dla firmy remontowej', 'marcin_r', '3 000 zł', 'Obecna strona to https://remonty-demo.example, chcemy ją odświeżyć i dodać galerię realizacji.', 'request', 4, 3, 21],
    ['2', 'useme', 'Sklep internetowy dla stolarni', 'Stolarnia Dębina', '6 500 zł', 'Sklep z meblami na wymiar, konfigurator wymiarów, płatności online.', 'request', 5, 5, 48],
    ['3', 'useme', 'Logo dla kawiarni', 'daniel', '600 zł', 'Proste, ciepłe logo do szyldu i na kubki.', 'request', 3, 8, 74],
    ['4', 'jobicy', 'Web Designer (Remote)', 'Demo Labs', '', 'We are looking for a designer who builds landing pages and small brand systems.', 'job', 3, 20, null],
    ['5', 'useme', 'Landing page dla kancelarii', 'Kancelaria Demo', '2 000 zł', 'Jedna strona, formularz kontaktowy, wersja na telefon.', 'request', 4, 26, 33],
  ];
  const insert = ctx.db.prepare('INSERT OR IGNORE INTO gigs (source, ext_id, title, company, url, budget, summary, kind, score, posted_at, fetched_at, offers) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const [ext, source, title, company, budget, summary, kind, score, hours, offers] of rows) {
    const info = insert.run(source, `demo-${ext}`, title, company, `https://orders.example.com/${ext}`, budget, summary, kind, score, at(hours), at(hours), offers);
    if (info.changes > 0) ctx.demo.track('gigs', Number(info.lastInsertRowid));
  }
}
