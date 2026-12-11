/**
 * Marks of a unit in the habitat, made from its own data: a pixel sigil (a symmetric pattern from its slug, so each
 * agent keeps the same face on every screen and every computer) and a unit code. Pure, so the tests pin them down.
 */

/** FNV-1a, 32 bits: a stable number from a text. */
export function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * An n×n pixel sigil, mirrored left to right like a face; never nearly empty and never a solid block (between a third
 * and two thirds of the cells of one half are on).
 */
export function pixelSigil(seed: string, n = 5): boolean[][] {
  const half = Math.ceil(n / 2);
  const cells = n * half;
  const words = [hash32(seed), hash32(`${seed}·1`), hash32(`${seed}·2`)];
  const bits = Array.from({ length: cells }, (_, i) => ((words[Math.floor(i / 32)]! >>> i % 32) & 1) === 1);
  const min = Math.ceil(cells / 3);
  const max = Math.floor((cells * 2) / 3);
  let on = bits.filter(Boolean).length;
  const spare = hash32(`${seed}·fill`);
  for (let i = 0; on < min && i < cells; i += 1) {
    const j = (spare + i * 7) % cells;
    if (!bits[j]) {
      bits[j] = true;
      on += 1;
    }
  }
  for (let i = 0; on > max && i < cells; i += 1) {
    const j = (spare + i * 5) % cells;
    if (bits[j]) {
      bits[j] = false;
      on -= 1;
    }
  }
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => bits[r * half + Math.min(c, n - 1 - c)]!));
}

const LATIN: Record<string, string> = { а: 'A', б: 'B', в: 'V', г: 'G', д: 'D', к: 'K', л: 'L', м: 'M', н: 'N', п: 'P', р: 'R', с: 'S', т: 'T', ф: 'F', х: 'H', ц: 'C', ч: 'C', ш: 'S', щ: 'S', з: 'Z', ж: 'Z' };

/** The unit's code, three consonants and digits: «HNT000743» for the hunter #7 (the digits end with a check pair). */
export function unitCode(slug: string, id: number): string {
  const letters = [...slug.toLowerCase()]
    .map((ch) => LATIN[ch] ?? ch.toUpperCase())
    .filter((ch) => /[B-DF-HJ-NP-TV-Z]/.test(ch))
    .join('');
  const head = `${letters}XXX`.slice(0, 3);
  return `${head}${String(id % 10_000).padStart(4, '0')}${String(hash32(slug) % 100).padStart(2, '0')}`;
}

/** The department's class code: its first four letters. */
export const classCode = (title: string): string => title.replace(/[^\p{L}]/gu, '').slice(0, 4).toUpperCase() || '—';

export type Band = 'high' | 'mid' | 'low' | 'none';

/** How steady a unit is: most of its runs came to something / about half / few; none with too few runs to say. */
export function bandOf(stability: number | null): Band {
  if (stability === null) return 'none';
  if (stability >= 0.7) return 'high';
  if (stability >= 0.4) return 'mid';
  return 'low';
}
