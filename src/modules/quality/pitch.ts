import type { QualityReport, Severity } from './contract';
import { RULE_BY_ID } from './rules';

/**
 * Customer-facing wording of the rules that a business owner can understand and check for themselves.
 * Only these rules go into a pitch; the technical ones (headers, cookies) stay in the full report.
 */
export type PitchLanguage = 'pl' | 'en';

const CLIENT: Record<string, Record<PitchLanguage, string>> = {
  'seo.robots.noindex': { pl: 'strona jest zablokowana przed indeksowaniem (noindex), więc Google jej nie pokaże w wynikach', en: 'the page is blocked from indexing (noindex), so Google will not show it in search results' },
  'seo.title.missing': { pl: 'brak tytułu strony (title), więc Google i karta przeglądarki nie wiedzą, jak ją nazwać', en: 'the page has no title tag, so Google and the browser tab cannot name it' },
  'seo.desc.missing': { pl: 'brak opisu strony (meta description), przez co Google pokazuje przypadkowy fragment tekstu', en: 'there is no meta description, so Google shows a random snippet of text' },
  'seo.h1.missing': { pl: 'brak głównego nagłówka (H1), więc wyszukiwarka nie wie, o czym jest strona', en: 'there is no main heading (H1), so search engines cannot tell what the page is about' },
  'seo.viewport.missing': { pl: 'brak ustawień wersji mobilnej: na telefonie strona wyświetla się jak pomniejszona wersja na komputer', en: 'there is no mobile setup: on a phone the page shows as a shrunken desktop version' },
  'a11y.zoom.disabled': { pl: 'zablokowane powiększanie strony na telefonie, co utrudnia czytanie osobom słabiej widzącym', en: 'zooming is disabled on phones, which makes reading hard for people with weaker eyesight' },
  'sec.https.redirect': { pl: 'adres bez https nie przekierowuje na bezpieczną wersję strony', en: 'the address without https does not redirect to the secure version of the site' },
  'sec.cms.outdated': { pl: 'strona działa na starej wersji WordPressa, do której są publicznie znane luki; boty wyszukują takie strony automatycznie', en: 'the site runs an old version of WordPress with publicly known holes, and bots look for such sites automatically' },
  'sec.lib.vulnerable': { pl: 'strona używa starej wersji biblioteki (jQuery lub Bootstrap) z opisaną publicznie luką bezpieczeństwa', en: 'the site uses an old version of a library (jQuery or Bootstrap) with a publicly listed security hole' },
  'sec.tls.expired': { pl: 'certyfikat https wygasł, więc przeglądarka pokazuje odwiedzającym ostrzeżenie „Połączenie nie jest prywatne”', en: 'the https certificate has expired, so browsers show visitors a "Your connection is not private" warning' },
  'sec.tls.expiring': { pl: 'certyfikat https wygasa w ciągu trzech tygodni; bez automatycznego odnowienia strona zacznie pokazywać ostrzeżenie', en: 'the https certificate expires within three weeks; without automatic renewal the site will start showing a warning' },
  'sec.tls.invalid': { pl: 'certyfikat https nie przechodzi weryfikacji przeglądarki, więc odwiedzający widzą ostrzeżenie', en: 'the https certificate fails the browser check, so visitors see a warning' },
  'sec.mixed': { pl: 'część zasobów ładuje się przez http na stronie https, więc przeglądarka ostrzega lub je blokuje', en: 'some files load over http on an https page, so the browser warns about them or blocks them' },
  'sec.form.http': { pl: 'formularz wysyła dane bez szyfrowania (http)', en: 'a form sends its data without encryption (http)' },
  'seo.link.broken': { pl: 'na stronie są linki, które nie działają (błąd 404)', en: 'the page has links that do not work (404 errors)' },
  'run.mobile.overflow': { pl: 'na telefonie strona jest szersza niż ekran i przewija się w poziomie', en: 'on a phone the page is wider than the screen and scrolls sideways' },
  'run.lcp': { pl: 'główna treść pojawia się powoli (ponad 2,5 s według pomiaru)', en: 'the main content appears slowly (over 2.5 s in our measurement)' },
  'run.console': { pl: 'w konsoli strony są błędy JavaScript, więc część elementów może nie działać', en: 'the page logs JavaScript errors, so some elements may not work' },
  'run.mobile.img.stretched': { pl: 'na telefonie zdjęcia są rozciągnięte lub spłaszczone', en: 'on a phone the photos are stretched or squashed' },
  'run.mobile.img.lowres': { pl: 'na telefonie zdjęcia wyglądają na rozmyte lub pikselowe', en: 'on a phone the photos look blurry or pixelated' },
  'run.mobile.jank': { pl: 'na telefonie przewijanie strony się zacina', en: 'on a phone the page stutters while scrolling' },
  'run.img.broken': { pl: 'część zdjęć na stronie się nie ładuje', en: 'some images on the page do not load' },
  'run.requests': { pl: 'strona prosi o pliki, których nie ma (błędy 404), co spowalnia ładowanie', en: 'the page asks for files that do not exist (404 errors), which slows loading' },
  'run.weight': { pl: 'strona jest bardzo ciężka (ponad 3 MB), co na telefonie oznacza długie czekanie', en: 'the page is very heavy (over 3 MB), which means a long wait on a phone' },
  'run.cls': { pl: 'elementy strony „skaczą” podczas ładowania, przez co łatwo kliknąć obok', en: 'elements jump around while the page loads, which makes it easy to tap the wrong thing' },
  'seo.og.missing': { pl: 'brak podglądu linku (Open Graph): po wklejeniu w Messenger czy Facebooka wychodzi pusta, szara karta', en: 'there is no link preview (Open Graph): pasted into Messenger or Facebook the link shows an empty grey card' },
  'seo.www.split': { pl: 'strona działa pod dwoma adresami (z www i bez), co dzieli jej pozycję w Google', en: 'the site answers on two addresses (with and without www), which splits its ranking in Google' },
  'seo.img.alt': { pl: 'zdjęcia bez opisów (alt), co obniża widoczność w Google i utrudnia korzystanie osobom niewidomym', en: 'images have no alt text, which lowers visibility in Google and makes the site hard to use for blind visitors' },
  'perf.compress': { pl: 'strona nie jest kompresowana, więc ładuje się wolniej niż mogłaby', en: 'the page is not compressed, so it loads slower than it could' },
  'sec.csp.missing': { pl: 'brak podstawowych zabezpieczeń przeglądarki (np. Content-Security-Policy)', en: 'basic browser protections are missing (for example Content-Security-Policy)' },
  'seo.sitemap.missing': { pl: 'brak mapy strony (sitemap.xml), co spowalnia wejście nowych podstron do Google', en: 'there is no sitemap.xml, which slows down new pages getting into Google' },
  'seo.canonical.missing': { pl: 'brak adresu kanonicznego (canonical), więc Google może traktować ten sam adres jako duplikaty', en: 'there is no canonical address, so Google may treat the same page at different addresses as duplicates' },
  'seo.lang.missing': { pl: 'nie ustawiono języka strony (lang), co utrudnia tłumaczenie i czytniki ekranu', en: 'the page language is not set (lang), which hurts translation and screen readers' },
};

/**
 * A sentence about what a visitor sees needs the browser's word, not only the code's: a site without the viewport tag may
 * give phones a page of their own or add the tag by script, and then «a shrunken desktop version» is not true.
 */
const NEEDS_ONE_OF: Record<string, readonly string[]> = {
  'seo.viewport.missing': ['run.mobile.overflow', 'run.mobile.text.small'],
};

const WEIGHT: Record<Severity, number> = { high: 30, medium: 20, low: 10 };

export interface Pitch {
  score: number;
  host: string;
  /** the most telling findings, in the customer's words */
  items: { ruleId: string; text: string }[];
  /** a ready paragraph for the letter; empty when there is nothing worth saying */
  text: string;
}

const hostOf = (target: string): string => {
  try {
    return new URL(target).hostname.replace(/^www\./, '');
  } catch {
    return target;
  }
};

/**
 * A short paragraph for the first letter built only from what the check really found: the score and the three most telling problems
 * that a business owner can verify. A site that passes well gets no pitch (a strong site is not a reason to write).
 */
export function buildPitch(report: QualityReport, language: PitchLanguage): Pitch {
  const host = hostOf(report.target);
  const seen = new Set<string>();
  const found = new Set(report.findings.map((f) => f.ruleId));
  const proved = (id: string): boolean => NEEDS_ONE_OF[id]?.some((x) => found.has(x)) ?? true;
  const candidates = report.findings
    .map((f) => ({ ruleId: f.ruleId, rule: RULE_BY_ID.get(f.ruleId) }))
    .filter((c) => c.rule && CLIENT[c.ruleId] && proved(c.ruleId) && !seen.has(c.ruleId) && !!seen.add(c.ruleId))
    .sort((a, b) => WEIGHT[b.rule!.severity] - WEIGHT[a.rule!.severity]);
  const items = candidates.slice(0, 3).map((c) => ({ ruleId: c.ruleId, text: CLIENT[c.ruleId]![language] }));
  if (items.length === 0 || report.score >= 90) return { score: report.score, host, items: [], text: '' };
  const list = items.map((i, n) => `${n + 1}) ${i.text}`).join('; ');
  const text =
    language === 'pl'
      ? `Wykonałem szybki, automatyczny audyt strony ${host}: wynik ${report.score}/100. Najważniejsze, co zauważyłem: ${list}. To rzeczy, które da się poprawić w krótkim czasie. Chętnie pokażę, jak mogłaby wyglądać poprawiona wersja.`
      : `I ran a quick automated audit of ${host}: ${report.score}/100. The main things I noticed: ${list}. These can be fixed fairly quickly, and I would be glad to show what an improved version could look like.`;
  return { score: report.score, host, items, text };
}
