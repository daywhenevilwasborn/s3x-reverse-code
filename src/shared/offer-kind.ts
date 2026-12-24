/** The kinds of work we take on freelance boards: the draft of an offer, its price and the win rate go by them. */
export const OFFER_KINDS = ['site', 'shop', 'logo', 'automation', 'other'] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];

const SHOP = /(sklep|woocommerce|shoper|prestashop|e-?commerce|shopify|koszyk|płatno)/i;
const LOGO = /(logo|logotyp|wektoryzacj|identyfikacj|branding|księg[ai] znaku)/i;
const AUTOMATION = /(automatyzacj|skrypt|scrap|integracj|zapier|n8n|chatbot|\bbot\b|aplikacj|generator|panel|api\b)/i;
const SITE = /(stron|witryn|landing|wordpress|elementor|www|portfolio|wizyt)/i;

/** What an order asks for, from its own words. */
export function offerKindOf(gig: { title: string; summary: string; category: string }): OfferKind {
  const title = gig.title;
  const all = `${gig.title} ${gig.summary} ${gig.category}`;
  // the title decides first; the longer description only breaks a tie
  for (const [kind, re] of [['shop', SHOP], ['logo', LOGO], ['automation', AUTOMATION], ['site', SITE]] as const) if (re.test(title)) return kind;
  // the description alone is trusted for the clear kinds only: "skrypt" or "panel" in a long text says little about the job
  for (const [kind, re] of [['shop', SHOP], ['logo', LOGO], ['site', SITE]] as const) if (re.test(all)) return kind;
  return 'other';
}
