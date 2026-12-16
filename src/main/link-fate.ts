import { isHttpUrl } from '@shared/text';

/** Whose page wants to leave its address: REVERSE's own screen, a web page we opened on purpose, or anything else. */
export type PageKind = 'app' | 'web' | 'other';
export type LinkFate = 'stay' | 'chrome' | 'block';

/**
 * Where a link goes. Only the app's own screen may send one to the owner's browser: there he clicked it. A web page we
 * opened (the panel, a site being checked) moves inside its own window, and nothing it does reaches his desktop: a
 * checked site that forwards itself used to open in front of him, one «open this link?» after another (16.12).
 */
export function linkFate(page: PageKind, url: string, appUrl: boolean): LinkFate {
  if (page === 'web') return isHttpUrl(url) ? 'stay' : 'block';
  if (appUrl) return 'stay';
  return page === 'app' && isHttpUrl(url) ? 'chrome' : 'block';
}
