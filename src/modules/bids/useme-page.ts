/**
 * What a Useme order page shows a visitor who is not logged in (that is how REVERSE looks at it).
 *
 * An order that still takes offers has the «Dodaj ofertę» link (`/pl/jobs/<id>/offer/start/`) and «Zapytaj o
 * szczegóły» next to its budget. Once the client closes the order (picked someone, or gave up), the page stays up
 * with the same budget and listing deadline, but both links are gone. Checked on real pages on 19.11.2026: the
 * plumber's site order 147689, closed the day after it was posted, still said «Ważne przez 30 dni».
 *
 * Useme does not show visitors whom the client picked, so a closed order can also be one where we were chosen:
 * that is why the check only ever touches offers that are still «ждём ответа», never «выбрали нас».
 */
export type UsemeJobState = 'open' | 'closed' | 'blocked' | 'unknown';

export interface UsemeJobPage {
  state: UsemeJobState;
  /** the public deadline of the listing (JSON-LD `validThrough`), YYYY-MM-DD */
  validThrough: string | null;
}

/**
 * Cloudflare's own pages (a challenge, or «Access denied» after too many requests): the order was not seen at all.
 * Not `challenge-platform` / `__CF$cv$params`: Cloudflare puts that script into every normal Useme page too.
 */
const BLOCK_MARKS = [/<title>\s*Just a moment/i, /<title>[^<]*Attention Required!?\s*\|\s*Cloudflare/i, /used Cloudflare to restrict access/i, /<title>\s*Access denied/i, /window\._cf_chl_opt/, /id="cf-chl-widget/];

/** The budget line of the sidebar, in the page's Polish (as UTF-8 or an HTML entity) or English version. */
const BUDGET = /Bud(?:ż|&#380;|&#x17c;|&zdot;)et|>\s*Budget\s*</i;

/** The number of the order at the end of its address: `/jobs/strona-internetowa,147689/` → 147689. */
export function usemeJobId(url: string): string | null {
  return /([0-9]{5,})\/?(?:[?#].*)?$/.exec(url)?.[1] ?? null;
}

/**
 * Reads an order page. `open` needs the order's own «Dodaj ofertę» link; `closed` needs positive signs that this is
 * a whole order page (its JSON-LD and the budget line) with that link missing; anything else is `unknown`, and a
 * Cloudflare page is `blocked`. When the order's number is given, only a link to that number counts as its own.
 */
export function readUsemeJobPage(html: string, jobId?: string | null): UsemeJobPage {
  const page = html.slice(0, 800_000);
  if (BLOCK_MARKS.some((re) => re.test(page))) return { state: 'blocked', validThrough: null };
  const validThrough = /"validThrough"\s*:\s*"(\d{4}-\d{2}-\d{2})/.exec(page)?.[1] ?? null;
  const isOrderPage = validThrough !== null || /"@type"\s*:\s*"JobPosting"/.test(page);
  if (!isOrderPage) return { state: 'unknown', validThrough };
  const offerLink = jobId ? new RegExp(`/jobs/${jobId}/offer/start/`) : /\/jobs\/\d+\/offer\/start\//;
  if (offerLink.test(page)) return { state: 'open', validThrough };
  // a page cut short or redrawn differently has no budget line: that is not a sign of a closed order
  if (!BUDGET.test(page)) return { state: 'unknown', validThrough };
  return { state: 'closed', validThrough };
}
