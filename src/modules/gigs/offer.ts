import type { Gig } from './contract';

/**
 * A first draft of an offer for a Useme order: a Polish text the owner reads, edits and sends himself.
 * Nothing here talks to the board; it only builds text from the order and from what we have shown before.
 */
export const OFFER_KINDS = ['site', 'shop', 'logo', 'automation', 'other'] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];

export interface OfferDraft {
  kind: OfferKind;
  text: string;
  price: number;
  days: number;
  /** parts of the text the owner has to fill in or check before sending */
  todo: string[];
}

/** Useme refuses a term shorter than this many working days. */
export const MIN_DAYS = 7;

const SHOP = /(sklep|woocommerce|shoper|prestashop|e-?commerce|shopify|koszyk|płatno)/i;
const LOGO = /(logo|logotyp|wektoryzacj|identyfikacj|branding|księg[ai] znaku)/i;
const AUTOMATION = /(automatyzacj|skrypt|scrap|integracj|zapier|n8n|chatbot|\bbot\b|aplikacj|generator|panel|api\b)/i;
const SITE = /(stron|witryn|landing|wordpress|elementor|www|portfolio|wizyt)/i;

export function offerKindOf(gig: Pick<Gig, 'title' | 'summary' | 'category'>): OfferKind {
  const title = gig.title;
  const all = `${gig.title} ${gig.summary} ${gig.category}`;
  // the title decides first; the longer description only breaks a tie
  for (const [kind, re] of [['shop', SHOP], ['logo', LOGO], ['automation', AUTOMATION], ['site', SITE]] as const) if (re.test(title)) return kind;
  // the description alone is trusted for the clear kinds only: "skrypt" or "panel" in a long text says little about the job
  for (const [kind, re] of [['shop', SHOP], ['logo', LOGO], ['site', SITE]] as const) if (re.test(all)) return kind;
  return 'other';
}

const BASE_PRICE: Record<OfferKind, number> = { site: 2000, shop: 3200, logo: 400, automation: 900, other: 0 };
const BASE_DAYS: Record<OfferKind, number> = { site: 10, shop: 14, logo: 7, automation: 7, other: 10 };

/** A figure from the order's budget text ("1 000 – 3 000 zł"): the upper-middle of a range, never the bottom of it. */
export function priceFromBudget(budget: string): number | null {
  const nums = [...budget.matchAll(/\d[\d\s.]*/g)].map((m) => Number(m[0].replace(/[\s.]/g, ''))).filter((n) => Number.isFinite(n) && n > 0);
  if (nums.length === 0) return null;
  const lo = Math.min(...nums);
  const hi = Math.max(...nums);
  return Math.round((lo + (hi - lo) * 0.6) / 50) * 50 || lo;
}

const SCOPE: Record<OfferKind, string[]> = {
  site: ['projekt graficzny dopasowany do marki, a nie przeklejony szablon', 'wersja mobilna i szybkie ładowanie', 'formularz kontaktowy i podstawowe SEO', 'możliwość samodzielnej edycji treści po wdrożeniu'],
  shop: ['katalog produktów z filtrami i wyszukiwarką', 'koszyk, płatności online i metody dostawy', 'import produktów oraz panel do ich edycji', 'wersja mobilna i szybkie ładowanie'],
  logo: ['2–3 propozycje koncepcji do wyboru', 'poprawki do akceptacji', 'pliki wektorowe (SVG, PDF) i rastrowe (PNG) oraz wersje jedno- i dwukolorowe'],
  automation: ['krótka analiza procesu i uzgodnienie zakresu', 'wykonanie skryptu lub integracji', 'test na Państwa danych', 'instrukcja obsługi i przekazanie kodu'],
  other: ['uzgodnienie zakresu i terminu', 'wykonanie zgodnie z opisem zlecenia', 'poprawki po przekazaniu'],
};

const INTRO: Record<OfferKind, string> = {
  site: 'Projektuję i buduję strony internetowe od pomysłu po wdrożenie, a opisane zlecenie mieści się w tym zakresie.',
  shop: 'Buduję sklepy internetowe i strony firmowe od układu po wdrożenie, a opisane zlecenie mieści się w tym zakresie.',
  logo: 'Zajmuję się projektowaniem logo i prostych identyfikacji, a opisane zlecenie mieści się w tym zakresie.',
  automation: 'Piszę skrypty, integracje i niewielkie aplikacje webowe, a opisane zlecenie mieści się w tym zakresie.',
  other: 'Opis zlecenia jest dla mnie jasny i chętnie podejmę się jego realizacji.',
};

const QUESTION: Record<OfferKind, string> = {
  site: 'Czy mają Państwo już materiały (logo, teksty, zdjęcia)? Od tego zależy ostateczny termin.',
  shop: 'Ile produktów ma się znaleźć w sklepie i jakie metody płatności i dostawy są potrzebne?',
  logo: 'W jakim stylu ma być logo i gdzie będzie używane (internet, druk, oznakowanie)?',
  automation: 'Z jakich systemów lub źródeł danych mam korzystać i w jakiej formie ma wyglądać wynik?',
  other: 'Czy mogą Państwo doprecyzować zakres i oczekiwany termin?',
};

const SHEAR = 'https://shear.pages.dev';
const MIRRA = 'https://mirra-perfumy.pages.dev';
const DEFAULT_PORTFOLIO = 'https://doba-kawa.pages.dev';

/** Polish style: no separator in four digits (4200), a space from five (12 000). */
const money = (n: number): string => (n >= 10_000 ? String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') : String(n));

export function draftOffer(gig: Pick<Gig, 'title' | 'summary' | 'category' | 'budget'>, portfolioUrl = ''): OfferDraft {
  const kind = offerKindOf(gig);
  const price = priceFromBudget(gig.budget) ?? BASE_PRICE[kind];
  const days = Math.max(MIN_DAYS, BASE_DAYS[kind]);
  const todo: string[] = [];
  if (price === 0) todo.push('cena: zlecenie nie pasuje do żadnej kategorii, wpisz ją sam');

  const links =
    kind === 'logo'
      ? []
      : [portfolioUrl || DEFAULT_PORTFOLIO, SHEAR, ...(kind === 'shop' || kind === 'site' ? [MIRRA] : [])];
  if (kind === 'logo') todo.push('dodaj linki do przykładowych logo, w bazie ich nie ma');

  const lines = [
    'Dzień dobry,',
    '',
    INTRO[kind],
    '',
    'W ramach realizacji zapewniam:',
    ...SCOPE[kind].map((s) => `- ${s}`),
    '',
    ...(links.length ? ['Przykłady moich realizacji:', ...links.map((l) => `- ${l}`), ''] : []),
    `Wycena: ${price > 0 ? `${money(price)} zł` : '[kwota]'} z przekazaniem praw autorskich. Realizacja w ok. ${days} dni roboczych od dostarczenia materiałów.`,
    '',
    QUESTION[kind],
    '',
    'Pozdrawiam',
  ];
  return { kind, text: lines.join('\n'), price, days, todo };
}
