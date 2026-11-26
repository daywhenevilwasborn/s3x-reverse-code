/**
 * Old software a site shows to every visitor (26.11, Lelouch: a security check as a service). Only what the page itself
 * sends: the WordPress version in its generator tag or in the ?ver= of its own files, the jQuery and Bootstrap versions
 * in the addresses of their files. Nothing is probed: no hidden paths are tried, no requests beyond the page.
 *
 * The thresholds are public facts, kept here with their reason:
 *   WordPress below 6.6 (July 2024): older branches get only the most critical fixes and many plugins drop them;
 *   jQuery below 3.5.0: CVE-2020-11022 / CVE-2020-11023 (XSS in its HTML handling);
 *   Bootstrap 3 below 3.4.1, 4 below 4.3.1: CVE-2019-8331 (XSS in tooltips and popovers).
 * Renderer-safe (no Node imports): the quality check, the lead check and the lead card use it.
 */

export type WebPart = 'WordPress' | 'jQuery' | 'Bootstrap';

export interface PartVersion {
  part: WebPart;
  version: string;
  /** a version with publicly known holes, or a branch past its support */
  outdated: boolean;
  /** why, in a few words (Russian, for the report and the lead card) */
  why?: string;
}

export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

function first(html: string, res: RegExp[]): string | null {
  for (const re of res) {
    const m = re.exec(html);
    if (m?.[1]) return m[1];
  }
  return null;
}

export function partVersions(html: string): PartVersion[] {
  const out: PartVersion[] = [];
  const wp = first(html, [
    /<meta[^>]+name=["']generator["'][^>]+content=["']WordPress\s+(\d+\.\d+(?:\.\d+)?)/i,
    /<meta[^>]+content=["']WordPress\s+(\d+\.\d+(?:\.\d+)?)["'][^>]+name=["']generator["']/i,
    // only WordPress's own files carry its version in ?ver= (its bundled jQuery carries jQuery's)
    /\/wp-includes\/(?:css\/|js\/(?:wp-|dist\/|comment-reply))[^"'\s>]*\?ver=(\d+\.\d+(?:\.\d+)?)["'&\s>]/i,
  ]);
  if (wp) {
    const old = compareVersions(wp, '6.6') < 0;
    out.push({ part: 'WordPress', version: wp, outdated: old, ...(old ? { why: 'ветка старше 6.6 (июль 2024): исправления только самые критичные, плагины её бросают' } : {}) });
  }
  const jq = first(html, [/jquery[.-](\d+\.\d+\.\d+)(?:\.slim)?(?:\.min)?\.js/i, /\/jquery(?:\.min)?\.js\?ver=(\d+\.\d+\.\d+)/i, /jquery\/(\d+\.\d+\.\d+)\/jquery/i]);
  if (jq) {
    const old = compareVersions(jq, '3.5.0') < 0;
    out.push({ part: 'jQuery', version: jq, outdated: old, ...(old ? { why: 'известные уязвимости CVE-2020-11022 и CVE-2020-11023 (XSS)' } : {}) });
  }
  const bs = first(html, [/bootstrap(?:@|\/|-)(\d+\.\d+\.\d+)/i]);
  if (bs) {
    const major = Number(bs.split('.')[0]);
    const old = (major === 3 && compareVersions(bs, '3.4.1') < 0) || (major === 4 && compareVersions(bs, '4.3.1') < 0) || major < 3;
    out.push({ part: 'Bootstrap', version: bs, outdated: old, ...(old ? { why: 'известная уязвимость CVE-2019-8331 (XSS в подсказках)' } : {}) });
  }
  return out;
}

/** The page states its WordPress version in a generator tag (it tells bots which holes to try). */
export const versionExposed = (html: string): boolean => /<meta[^>]+(?:name=["']generator["'][^>]+content=["']WordPress\s+\d|content=["']WordPress\s+\d[^>]+name=["']generator["'])/i.test(html);
