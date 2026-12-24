import { FixPricesSchema, type FixPrices } from './settings';

/** whose letters and price list: the USA (English, dollars) or Poland (Polish, złoty) */
export type LetterRegion = 'us' | 'pl';

/**
 * The fix offer (decided with the owner 2026-11-03): a site that exists and works for its owner is not replaced, the one
 * problem we found is fixed for a fixed price; a full new site is mentioned in one line only. Prices are the price list,
 * agents never invent their own. A missing site keeps the old offer (a free preview of a new site).
 */
export interface FixOffer {
  problem: string;
  price: string;
  /** what we do, in the letter's language, ready to paste */
  what: string;
  /** the problem in a few words, for the «I also noticed …» line */
  also: string;
}

// «browar» is a Polish brewery: a bare «brow» took an English brow bar (eyebrows, booked by the hour) for a shop
const ORDER_NICHE = /bak|piekar|cukier|cake|tort|cafe|coffee|kawiar|restaur|pizza|sushi|bistro|deli|florist|kwiac|flower|brew|browar/i;
/** Businesses whose customers order something (a cake, a table, flowers) rather than book a time. */
export const isOrderingNiche = (niche: string): boolean => ORDER_NICHE.test(niche);

/** Businesses whose clients book a time: only these (and the ordering ones) are offered online booking (a gallery got it). */
const BOOKING_NICHE = /salon|spa\b|nail|lash|brow|beauty|barber|hair|tattoo|pierc|massage|yoga|pilates|fitness|gym|studio|dental|dentist|orthodon|clinic|chiro|physio|therap|vet\b|veterin|groom|photograph|esthetic|wax|tann|lesson|tutor|dance|martial|boxing|climb|escape|fryzjer|kosmet|paznok|masaż|joga|gabinet|klinik|dentyst|weteryn|tatua/i;

/** fixes sold only next to a bigger one, never as the reason to write */
const MINOR_FIXES = ['dated', 'no_tel', 'outdated_cms'];

export const DEFAULT_FIX_PRICES: FixPrices = FixPricesSchema.parse({});

/** A price as the letter writes it: «$149» or «449 zł». */
export const priceText = (region: LetterRegion, n: number): string => (region === 'us' ? `$${n}` : `${n} zł`);

/** Every price of the region as written in a letter (what the check lets through). */
export function priceList(region: LetterRegion, prices: FixPrices = DEFAULT_FIX_PRICES): string[] {
  return Object.values(prices[region]).map((n) => priceText(region, n));
}

/** The one fix to offer for what the site check found (the most visible problem first), or null: then offer a new site. */
export function fixOffer(problems: readonly string[], region: LetterRegion, niche = '', prices: FixPrices = DEFAULT_FIX_PRICES): FixOffer | null {
  return fixOffers(problems, region, niche, prices)[0] ?? null;
}

/**
 * Every fix from the price list the site needs, the most visible first. The letter sells the first one (one price) and
 * names up to two more in one line, so the owner sees everything we found and picks what matters (decided with the owner).
 */
export function fixOffers(problems: readonly string[], region: LetterRegion, niche = '', prices: FixPrices = DEFAULT_FIX_PRICES): FixOffer[] {
  if (problems.some((p) => ['closed', 'unreachable', 'parked', 'flash', 'legacy', 'hijacked'].includes(p))) return [];
  const ordering = ORDER_NICHE.test(niche);
  const booking = ordering || BOOKING_NICHE.test(niche);
  // what their customer SEES broken comes first (a warning page, code or template text on the page,
  // broken images and links, a page that does not fit the phone, a blank screen while it loads); what is not seen but
  // gets in the way (no online booking, a phone you cannot tap) comes second; the © year last
  const order = ['cert', 'raw_code', 'placeholder', 'broken_media', 'broken_links', 'no_mobile', 'slow', 'field_slow', 'no_https', 'no_booking', 'outdated_cms', 'no_tel', 'dated'].filter((p) => p !== 'no_booking' || booking);
  const found = order.filter((p) => problems.includes(p));
  // an old © year or a phone you cannot tap is too small to write about on its own, and old software is nothing a visitor
  // sees (a letter led by it only frightens): extras next to a real fix
  if (found.every((p) => MINOR_FIXES.includes(p))) return [];
  return found.map((problem) => offerOf(problem, region, ordering, prices));
}

function offerOf(problem: string, region: LetterRegion, ordering: boolean, prices: FixPrices): FixOffer {
  const what: Record<LetterRegion, Record<string, string>> = {
    us: {
      cert: 'fix the security certificate on your current website, so browsers stop warning your visitors',
      no_https: 'switch your current website to HTTPS, so browsers stop marking it "Not secure"',
      raw_code: 'remove the stray code from your homepage and check the rest of the website while I am there',
      placeholder: 'replace the leftover template text with real text about your business and check the other pages for the same',
      broken_media: 'bring back the missing images (or replace them) and check every page for more',
      broken_links: 'fix the broken links so every page opens, and check the whole website for others',
      no_booking: ordering ? 'set up online ordering on your current website, so customers order themselves' : 'set up online booking on your current website, so clients book themselves without calling',
      no_mobile: 'make your current website fit phones properly',
      // honest: we do not know yet what the platform lets us change, so no «caching» or other promise we may not keep
      slow: "find what slows your website down on phones, fix what can be fixed on your platform and send you the PageSpeed numbers before and after",
      // honest about Google's field data: it covers 28 days, so the real visitors' numbers move a month after the fix
      field_slow: "find what holds your website back on phones, fix it, show you the speed test before and after, and Google's real-visitor numbers again a month later",
      dated: 'update the old copyright year and the outdated bits at the bottom of your website',
      no_tel: 'make the phone number on your website tap-to-call on phones',
      outdated_cms: 'update the outdated software behind your website (with a backup first), close the known holes and send you a short report of what I changed',
    },
    pl: {
      cert: 'naprawię certyfikat na obecnej stronie, żeby przeglądarka przestała ostrzegać klientów',
      no_https: 'przełączę obecną stronę na HTTPS, żeby przeglądarka nie pisała „Niezabezpieczona”',
      raw_code: 'usunę kawałek kodu widoczny na stronie głównej i sprawdzę przy okazji resztę',
      placeholder: 'zamienię tekst zastępczy z szablonu na prawdziwy opis Waszej firmy i sprawdzę pozostałe podstrony',
      broken_media: 'przywrócę brakujące zdjęcia (albo podmienię je) i sprawdzę resztę stron',
      broken_links: 'naprawię linki prowadzące do błędu, żeby każda podstrona się otwierała',
      no_booking: ordering ? 'dodam zamówienia online do obecnej strony, żeby klienci zamawiali sami' : 'dodam zapisy online do obecnej strony, żeby klienci umawiali się sami, bez dzwonienia',
      no_mobile: 'dopasuję obecną stronę do telefonów',
      slow: 'sprawdzę, co spowalnia stronę na telefonach, poprawię to, co da się poprawić na tej platformie, i pokażę wynik PageSpeed przed i po',
      field_slow: 'sprawdzę, co spowalnia stronę u prawdziwych odwiedzających na telefonach, poprawię to i pokażę wyniki przed i po',
      dated: 'zaktualizuję stary rok w stopce i nieaktualne informacje na dole strony',
      no_tel: 'sprawię, że numer telefonu na stronie da się kliknąć, żeby od razu zadzwonić',
      outdated_cms: 'zaktualizuję przestarzałe oprogramowanie strony (najpierw kopia zapasowa), zamknę znane luki i wyślę krótki raport, co zmieniłem',
    },
  };
  const also: Record<LetterRegion, Record<string, string>> = {
    us: {
      cert: 'a browser security warning on the website',
      no_https: 'the website opens without HTTPS, so browsers say "Not secure"',
      raw_code: 'a bit of code showing as text on the homepage',
      placeholder: 'leftover template text on the page',
      broken_media: "some images that don't load",
      broken_links: 'links that lead to an error page',
      no_booking: ordering ? 'no way to order online' : 'no way to book online',
      slow: 'slow loading on phones',
      field_slow: "pages that take long to open for your real visitors on phones (Google's own data)",
      no_mobile: "the layout doesn't fit phones",
      dated: 'an old copyright year at the bottom',
      no_tel: "the phone number can't be tapped to call",
      outdated_cms: 'outdated software with publicly known holes behind the website',
    },
    pl: {
      cert: 'ostrzeżenie przeglądarki o certyfikacie',
      no_https: 'strona otwiera się bez HTTPS („Niezabezpieczona”)',
      raw_code: 'kawałek kodu widoczny jako tekst na stronie głównej',
      placeholder: 'tekst zastępczy z szablonu na stronie',
      broken_media: 'zdjęcia, które się nie ładują',
      broken_links: 'linki prowadzące do błędu 404',
      no_booking: ordering ? 'brak zamówień online' : 'brak zapisów online',
      slow: 'wolne ładowanie na telefonach',
      field_slow: 'wolne ładowanie u prawdziwych odwiedzających (dane Google)',
      no_mobile: 'układ nie mieści się na telefonie',
      dated: 'stary rok w stopce, strona wygląda na porzuconą',
      no_tel: 'numeru telefonu nie da się kliknąć',
      outdated_cms: 'przestarzałe oprogramowanie strony ze znanymi lukami',
    },
  };
  return { problem, price: priceText(region, prices[region][(problem === 'field_slow' ? 'slow' : problem) as keyof FixPrices['us']]), what: what[region][problem]!, also: also[region][problem]! };
}
