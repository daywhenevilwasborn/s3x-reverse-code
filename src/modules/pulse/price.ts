import { uiLocale } from '@renderer/i18n/language';

/** A price with as many digits as the coin needs: BTC to the cent, PEPE at 0.000003941 (it read «$0»). */
export const priceText = (n: number | null | undefined): string => {
  if (n === null || n === undefined) return '—';
  return n.toLocaleString(uiLocale(), n >= 100 ? { maximumFractionDigits: 2 } : n >= 1 ? { maximumFractionDigits: 4 } : { maximumSignificantDigits: 4 });
};
