/**
 * The buying-signal shape and its thresholds, safe for the renderer (no Node imports): signals.ts reads them in the
 * main process, the lead card shows them.
 */
export interface SiteSignals {
  /** a Google Ads conversion tag on the page: they pay for clicks today */
  googleAds: boolean;
  /** a Meta (Facebook/Instagram) pixel: they advertise there */
  metaAds: boolean;
  /** schema.org types in the page's JSON-LD (empty = none: AI search and Google get no structured facts) */
  schema: string[];
  /** AI crawlers that robots.txt shuts out of the whole site */
  aiBlocked: string[];
  /** who made the site, as its own footer credits it (an agency already has the account) */
  agency: string | null;
  /** words a visitor (or a crawler that runs no JavaScript) reads on the page; -1 = the site did not answer */
  words: number;
  /** the page has a visible main heading */
  h1: boolean;
  /** old software the page shows to everyone («WordPress 5.8», «jQuery 1.12.4»): a security reason to write (26.11) */
  outdated?: string[];
}

/** Under this many words the page is a JavaScript shell: assistants that read without running scripts see it empty. */
export const THIN_WORDS = 60;
