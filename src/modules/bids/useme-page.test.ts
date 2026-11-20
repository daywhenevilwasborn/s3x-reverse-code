import { describe, expect, it } from 'vitest';
import { readUsemeJobPage, usemeJobId } from './useme-page';

// trimmed from the real pages REVERSE saw on 19.11.2026 (not logged in): the open audit order 147734 and the
// plumber's site order 147689, closed by its client a day after it was posted
// every normal page also carries Cloudflare's own script (not a sign of a block)
const head = (until: string) =>
  `<html><head><title>Zlecenie | useme.com</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "JobPosting", "datePosted": "2026-11-18", "validThrough": "${until}T23:59:59"}</script></head><body>` +
  `<script>(function(){window.__CF$cv$params={r:'9a1b',t:'MTc2'};var a=document.createElement('script');a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js';document.head.appendChild(a);})();</script>`;
const sidebar = '<div class="job-details"><dt>Budżet</dt><dd>4000,00 PLN</dd><dt>Prawa autorskie</dt><dd>Przeniesienie praw autorskich</dd><dt>Ważne przez</dt><dd>30 dni</dd>';
const latest = '<h3>Najnowsze zlecenia z kategorii</h3><a href="/pl/jobs/aktualizacja-strony-na-joomla,147712/">Aktualizacja strony na Joomla</a></body></html>';
const OPEN = `${head('2026-12-19')}${sidebar}<a class="button button--yellow-solid w-full" href="/pl/jobs/147734/offer/start/"> Dodaj ofertę </a><a class="button" href="/pl/mesg/compose/147734/726419/"> Zapytaj o szczegóły </a></div>${latest}`;
const CLOSED = `${head('2026-12-18')}${sidebar}</div>${latest}`;

describe('reading a Useme order page', () => {
  it('takes the order number from the end of its address', () => {
    expect(usemeJobId('https://useme.com/pl/jobs/strona-internetowa,147689/')).toBe('147689');
    expect(usemeJobId('https://useme.com/pl/jobs/strona-internetowa,147689')).toBe('147689');
    expect(usemeJobId('https://useme.com/pl/jobs/')).toBeNull();
  });

  it('sees an order that still takes offers by its own «Dodaj ofertę» link', () => {
    expect(readUsemeJobPage(OPEN, '147734')).toEqual({ state: 'open', validThrough: '2026-12-19' });
    expect(readUsemeJobPage(OPEN)).toMatchObject({ state: 'open' });
  });

  it('sees a closed order: the whole page is there, with its budget and deadline, but the link to offer is gone', () => {
    expect(readUsemeJobPage(CLOSED, '147689')).toEqual({ state: 'closed', validThrough: '2026-12-18' });
  });

  it('does not take another order’s link for this order’s own', () => {
    const foreign = CLOSED.replace(latest, '<a href="/pl/jobs/147712/offer/start/">Dodaj ofertę</a>' + latest);
    expect(readUsemeJobPage(foreign, '147689').state).toBe('closed');
  });

  it('says nothing about an order it could not really see: Cloudflare pages, other pages, a page cut short', () => {
    expect(readUsemeJobPage('<html><head><title>Access denied | useme.com used Cloudflare to restrict access</title></head></html>').state).toBe('blocked');
    expect(readUsemeJobPage('<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={cvId: "3"};</script></body></html>').state).toBe('blocked');
    expect(readUsemeJobPage('<html><body><h1>Useme – faktury bez firmy</h1></body></html>').state).toBe('unknown');
    expect(readUsemeJobPage(head('2026-12-18')).state).toBe('unknown');
  });
});
