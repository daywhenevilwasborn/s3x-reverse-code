/**
 * Where a lead's address leads when that is another domain. Three real leads, three different stories: a spa that moved
 * to its own new domain (write, with the new address), a gym whose domain opens one place of a franchise (a chain), a
 * bakery whose old host was shut down (nobody there). The model used to be asked each time, and declined all three.
 */
import { onePlaceOfMany } from './signals-shared';

const bare = (host: string): string => host.toLowerCase().replace(/^(?:www|m)\./, '');

/** How much of a domain is made of the business's own words, in their order: «Wickham Body & Foot Spa» is all of wbodyspa. */
function ownShare(host: string, name: string): number {
  const words = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’`]/g, '').match(/[a-z0-9]+/g) ?? [];
  const shareOf = (label: string): number => {
    let rest = label;
    let used = 0;
    for (const w of words) {
      const at = rest.indexOf(w);
      // a single letter counts only where the last word ended: anywhere else it is chance
      if (at < 0 || (w.length < 3 && at > 0)) continue;
      used += w.length;
      rest = rest.slice(at + w.length);
    }
    return used >= 4 ? used / label.length : 0;
  };
  return Math.max(0, ...host.split('.').slice(0, -1).map((l) => shareOf(l.replace(/-/g, ''))));
}

export type Move = { kind: 'own' | 'branch' | 'stranger'; url: string; host: string };

/** Null = the address opens its own site. `named`: whether the page names the business (undefined = cannot be told). */
export function moveOf(from: string, landed: string, name: string, named?: boolean): Move | null {
  let start: URL;
  let end: URL;
  try {
    start = new URL(/^https?:\/\//i.test(from) ? from : `https://${from}`);
    end = new URL(landed);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(end.protocol)) return null;
  const [a, b] = [bare(start.hostname), bare(end.hostname)];
  if (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)) return null;
  const url = `${end.origin}/`;
  if (onePlaceOfMany(landed, name)) return { kind: 'branch', url, host: b };
  return { kind: named === true || (named !== false && ownShare(b, name) >= 0.6) || ownShare(b, name) >= 0.9 ? 'own' : 'stranger', url, host: b };
}
